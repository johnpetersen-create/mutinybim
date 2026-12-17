import { productBody, productOption, type LibraryEntry } from "@permitzip/bim-kernel";

const inch = 25.4;
const iron = "plumbing_gas.black_steel";
const enamel = "plumbing_gas.equipment_enamel_grey";

/** BelGAS P300 pp. 124–126. NPT body, upward flow, bonnet pointing up.
 * The two small NPT bodies share a casting. The 2 in casting is larger. */
export function gasServiceRegulators(version: string): LibraryEntry[] {
  return [false, true].flatMap(large => {
    const { cylinder, geometry } = productBody();
    const h = (large ? 6.13 : 4.5) * inch;
    const z = (large ? 2.87 : 2.31) * inch;
    const radius = (large ? 2.15 : 1.51) * inch;
    const head = (large ? 6.66 : 6.07) * inch - radius;
    const vent = (large ? 10.05 : 9.92) * inch - radius;
    const gasSizes = large ? [50.8] : [31.75, 38.1];

    cylinder(iron, 0, 0, h / 2, radius * 0.74, h);
    for (const end of [10, h - 10]) cylinder(iron, 0, 0, end, radius * 0.86, 20);
    cylinder(iron, 0, (head - radius) / 2, z, radius * 0.83, head + radius, "y");
    cylinder(iron, 0, radius + 4, z, radius * 0.94, 9, "y");
    cylinder(enamel, 0, head, z, 23, 72);
    for (let i = 0; i < 6; i++) cylinder(enamel, 0, head, z - 18 + i * 7, 40 + 9 * i, 7);
    cylinder(enamel, 0, head, z + 28, 7.75 * inch / 2, 10);
    cylinder(iron, 0, head, z + 28, 7.75 * inch / 2, 2);
    for (let i = 0; i < 12; i++) {
      const angle = i * Math.PI / 6;
      cylinder(iron, 92 * Math.cos(angle), head + 92 * Math.sin(angle), z + 28, 4, 19);
    }
    for (let i = 0; i < 4; i++) cylinder(enamel, 0, head, z + 39 + i * 10, 81 - i * 15, 12);
    cylinder(enamel, 0, head, z + 107, 22, 75);
    cylinder(iron, 0, head, z + 5.88 * inch - 4, 21, 8);
    cylinder(enamel, 0, (head + vent) / 2, z + 3.52 * inch, 17, vent - head, "y");
    cylinder(iron, 0, vent - 7, z + 3.52 * inch, 21, 14, "y");

    const body = large ? "2 in NPT" : "1.25–1.5 in NPT";
    const base: LibraryEntry = {
      id: "builtin:gas-service-regulator-" + (large ? "2" : "125") + "@1",
      definition: {
        familyName: "Utility gas service pressure reducer", typeName: body, category: "pipe_accessory",
        geometry, typeParams: [
          { name: "connection_size", label: "Nominal gas connection", kind: "length", unit: "mm", min: gasSizes[0]!, max: gasSizes[gasSizes.length - 1]! },
          { name: "inlet_pressure_psi", label: "Project inlet pressure", kind: "number", unit: "psi", min: 0, max: 80 },
          { name: "outlet_pressure_psi", label: "Delivery setpoint", kind: "number", unit: "psi", min: 1.5, max: 3 },
          { name: "service_stage", label: "Regulation stage", kind: "text" },
        ], typeValues: { connection_size: gasSizes[0]!, inlet_pressure_psi: 25, outlet_pressure_psi: 2, service_stage: "Utility service" },
        instanceParams: [{ name: "room", label: "Location", kind: "text" }],
        connectors: [
          { id: "in", label: "Utility inlet", domain: "pipe", systemKind: "natural_gas", flowDirection: "in",
            position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: { param: "connection_size" }, endType: "plumbing_gas.threaded" },
          { id: "out", label: "Delivery to meter", domain: "pipe", systemKind: "natural_gas", flowDirection: "out",
            position: [0, 0, h], direction: [0, 0, 1], shape: "round", diameter: { param: "connection_size" }, endType: "plumbing_gas.threaded" },
          { id: "vent", label: "Spring case vent to safe location", domain: "pipe", systemKind: "plumbing_gas.regulator_vent", flowDirection: "bidirectional",
            position: [0, vent, z + 3.52 * inch], direction: [0, 1, 0], shape: "round", diameter: inch, endType: "plumbing_gas.threaded" },
        ],
        symbol: [{ kind: "circle", center: [0, head], radius: 7.75 * inch / 2 }, { kind: "circle", center: [0, 0], radius: radius * 0.86 }],
        tagFields: ["mark"], source: { kind: "builtin", libraryVersion: version },
      },
    };
    return [base, productOption(base, {
      manufacturer: "BelGAS", model: "P302H · " + body, material: iron, geometry, access: ["top", 305],
      sheet: "https://damapi.marshbellofram.com/uploads/P300_Spec_Sheet_2916795edd.pdf",
      reference: "P300 pp. 124–126. P302H relieving, olive 655-788-005 spring (1.5–3 psig), ⅜ in orifice (80 psig max inlet). 1 in NPT vent. Verify utility approval, capacity, vent protection, termination and overpressure protection. Cast profile and fasteners schematic.",
      ...(!large ? { sizes: { param: "connection_size", mm: gasSizes } } : {}),
    })];
  });
}
