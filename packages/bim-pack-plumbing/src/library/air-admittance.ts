import { productBody, productOption, type LibraryEntry } from "@permitzip/bim-kernel";

const pvc = "plumbing_gas.pvc_white", screen = "plumbing_gas.black_steel";
const inch = 25.4;
const ratings = [
  { model: "39228", pipe: 1.5, height: 3.96, cap: 2.61, adapter: 1.68, hub: 2.2, branch: 20, stack: 8 },
  { model: "39016", pipe: 2, height: 4.69, cap: 2.68, adapter: 2.46, hub: 2.82, branch: 160, stack: 24 },
];

/** Oatey LCS1501c drawings A and B. The project riser may vary while
 * the factory valve, screen and supplied adapter stay together. */
export function airAdmittanceValves(version: string): LibraryEntry[] {
  return ratings.flatMap(({ model, pipe, height, cap, adapter, hub, branch, stack }) => {
    const { cylinder, geometry } = productBody();
    const z = (offset: number) => ({ param: "riser", add: offset });
    const r = cap * inch / 2, h = height * inch, a = adapter * inch;
    const outer = hub * inch / 2;
    cylinder(pvc, 0, 0, { param: "riser", scale: 0.5 }, (pipe === 2 ? 2.375 : 1.9) * inch / 2, { param: "riser" });
    cylinder(pvc, 0, 0, z(a / 2), outer - 1.5, a);
    for (const offset of [3, a - 4]) cylinder(pvc, 0, 0, z(offset), outer, 5);
    cylinder(screen, 0, 0, z(a + 5), r - 5, 10);
    for (let i = 0; i < 16; i++) {
      const angle = i * Math.PI / 8;
      cylinder(pvc, (r - 5) * Math.cos(angle), (r - 5) * Math.sin(angle), z(a + 5), 1.2, 10);
    }
    cylinder(pvc, 0, 0, z((a + h - 5) / 2), r, h - a - 15);
    for (let i = 0; i < 8; i++) cylinder(pvc, 0, 0, z(h - 15 + 1.875 * (i + 0.5)), r - i * 3.1, 1.875);
    const base: LibraryEntry = {
      id: "builtin:aav-pvc-" + Math.round(pipe * 10) + "@1",
      definition: {
        familyName: "Air admittance valve", typeName: pipe + " in PVC riser", category: "pipe_accessory",
        geometry, typeParams: [
          { name: "riser", label: "Field riser length", kind: "length", unit: "mm", min: 101.6, max: 1500 },
          { name: "connection_size", label: "Nominal pipe", kind: "length", unit: "mm", min: 1 },
        ], typeValues: { riser: 152.4, connection_size: pipe * inch }, instanceParams: [],
        connectors: [{ id: "vent_in", label: "Vent riser", domain: "pipe", systemKind: "vent", endType: "plumbing_gas.solvent_weld",
          shape: "round", position: [0, 0, 0], direction: [0, 0, -1], diameter: { param: "connection_size" }, flowDirection: "out" }],
        symbol: [{ kind: "circle", center: [0, 0], radius: r }, { kind: "circle", center: [0, 0], radius: pipe * inch / 2 }],
        source: { kind: "builtin", libraryVersion: version }, tagFields: ["mark"],
      },
    };
    const option = productOption(base, {
      manufacturer: "Oatey", model: "Sure-Vent " + model, material: pvc, geometry, access: ["top", 153],
      sheet: "https://media.oatey.com/asset/20e79faa-5f7a-4b0e-aaea-42a7c341b225/13_AirAdmittanceValves_Submittal_LCS1501.pdf",
      reference: "LCS1501c pp. 1–4, " + branch + " branch / " + stack + " stack DFU. PVC Schedule 40 adapter. Air enters the drain through the valve. Provide access and free air, at least 4 in above branch drain and 6 in above insulation. Check local code, outlet fit and primary venting. Screen and hub details schematic.",
    });
    return [base, option];
  });
}
