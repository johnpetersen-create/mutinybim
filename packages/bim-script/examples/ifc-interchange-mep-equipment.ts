/**
 * Synthetic IFC4 MEP equipment witness, not catalogue data or a sizing example.
 * Connects return air and exhaust air ducts with elbows, a sidewall exhaust grille
 * mounted on its side, a floor return register turned over, a hydronic circulator
 * pump on heating water, a domestic water heater on cold and hot water, and an air
 * handler joining both air and heating water, then exports that storey in IFC4.
 */
import { building, defineScript, documents, equipment, routes, units } from "@permitzip/bim-script";

const { mm } = units;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

export default defineScript({
  kind: "layout",
  parameters: {},
  reads: { levels: true, kinds: ["part_type", "part", "mep_system", "run_segment", "run_fitting"] },
  run(ctx) {
    ctx.note({ publicNote: "Authored synthetic return air, exhaust air, mounted air terminals, and pipe-connected hydronic and domestic water equipment for bounded IFC4 export on one storey." });
    const deck = building.level(ctx, { id: "mep4-deck", name: "Synthetic MEP deck", elevation: mm(3200) });

    const box = (size: [number, number, number]) => ({
      geometry: [{ kind: "box", center: [0, 0, size[2] / 2], size }],
      symbol: [{ kind: "rect", center: [0, 0], size: [size[0], size[1]] }],
    });
    const cyl = (radius: number, height: number, axis: "x" | "y" | "z" = "z") => ({
      geometry: [{ kind: "cylinder", center: [0, 0, axis === "z" ? height / 2 : radius], radius, height, axis }],
      symbol: [{ kind: "circle", center: [0, 0], radius }],
    });

    ctx.edit({
      type: "save_part_types",
      label: "Synthetic IFC4 air and water equipment",
      types: [
        {
          typeId: "mep4.ahu",
          definition: {
            familyName: "Synthetic hydronic AHU",
            typeName: "Supply, return and heating coil",
            category: "mechanical_equipment",
            typeParams: [],
            typeValues: {},
            instanceParams: [],
            connectors: [
              { id: "return", label: "Return", domain: "duct", systemKind: "return_air", flowDirection: "in", position: [-500, 0, 300], direction: [-1, 0, 0], shape: "rect", width: 300, height: 200 },
              { id: "hws", label: "Heating water in", domain: "pipe", systemKind: "heating_water_supply", flowDirection: "in", position: [0, -400, 300], direction: [0, -1, 0], shape: "round", diameter: 25.4 },
              { id: "hwr", label: "Heating water out", domain: "pipe", systemKind: "heating_water_return", flowDirection: "out", position: [0, 400, 300], direction: [0, 1, 0], shape: "round", diameter: 25.4 },
            ],
            ...box([1000, 800, 600]),
            tagFields: ["mark"],
            source: { kind: "builtin", libraryVersion: "example" },
          },
        },
        {
          typeId: "mep4.return-grille",
          definition: {
            familyName: "Synthetic return grille",
            typeName: "Side neck (turned over for floor)",
            category: "air_terminal",
            typeParams: [],
            typeValues: {},
            instanceParams: [],
            connectors: [
              // Turning over lifts the body above the floor. The side neck stays on its east face at +300 mm.
              { id: "neck", label: "Return neck", domain: "duct", systemKind: "return_air", flowDirection: "out", position: [200, 0, -300], direction: [1, 0, 0], shape: "rect", width: 300, height: 200 },
            ],
            geometry: [{ kind: "box", center: [0, 0, -300], size: [400, 400, 600] }],
            symbol: [{ kind: "rect", center: [0, 0], size: [400, 400] }],
            tagFields: ["mark"],
            source: { kind: "builtin", libraryVersion: "example" },
          },
        },
        {
          typeId: "mep4.exhaust-fan",
          definition: {
            familyName: "Synthetic exhaust fan",
            typeName: "Round inlet",
            category: "mechanical_equipment",
            typeParams: [],
            typeValues: {},
            instanceParams: [],
            connectors: [
              { id: "inlet", label: "Exhaust inlet", domain: "duct", systemKind: "exhaust_air", flowDirection: "in", position: [-250, 0, 300], direction: [-1, 0, 0], shape: "round", diameter: 200 },
            ],
            ...box([500, 500, 600]),
            tagFields: ["mark"],
            source: { kind: "builtin", libraryVersion: "example" },
          },
        },
        {
          typeId: "mep4.exhaust-grille",
          definition: {
            familyName: "Synthetic exhaust grille",
            typeName: "Ceiling neck (mounted on side)",
            category: "air_terminal",
            typeParams: [],
            typeValues: {},
            instanceParams: [],
            connectors: [
              // Drawn facing up (+Z); mount: "on_side" maps (x, y, z) -> (-z, y, x), so position [300, 0, -150] -> [150, 0, 300], direction [0, 0, -1] -> [1, 0, 0].
              { id: "neck", label: "Exhaust neck", domain: "duct", systemKind: "exhaust_air", flowDirection: "out", position: [300, 0, -150], direction: [0, 0, -1], shape: "round", diameter: 200 },
            ],
            geometry: [{ kind: "box", center: [300, 0, 0], size: [400, 400, 300] }],
            symbol: [{ kind: "rect", center: [300, 0], size: [400, 400] }],
            tagFields: ["mark"],
            source: { kind: "builtin", libraryVersion: "example" },
          },
        },
        {
          typeId: "mep4.pump",
          definition: {
            familyName: "Synthetic circulator pump",
            typeName: "25 mm inline",
            category: "pipe_accessory",
            typeParams: [{ name: "default_connection_type", label: "Connection type", kind: "text" }],
            typeValues: { default_connection_type: "RP" },
            instanceParams: [],
            connectors: [
              { id: "in", label: "Suction", domain: "pipe", systemKind: "heating_water_supply", flowDirection: "in", position: [-150, 0, 150], direction: [-1, 0, 0], shape: "round", diameter: 25.4 },
              { id: "out", label: "Discharge", domain: "pipe", systemKind: "heating_water_supply", flowDirection: "out", position: [150, 0, 150], direction: [1, 0, 0], shape: "round", diameter: 25.4 },
            ],
            ...cyl(150, 300, "x"),
            tagFields: ["mark"],
            source: { kind: "builtin", libraryVersion: "example" },
          },
        },
        {
          typeId: "mep4.water-heater",
          definition: {
            familyName: "Synthetic water heater",
            typeName: "Tank",
            category: "plumbing_fixture",
            typeParams: [{ name: "heater_kind", label: "Water heater kind", kind: "text" }],
            typeValues: { heater_kind: "tank" },
            instanceParams: [],
            connectors: [
              { id: "cold", label: "Cold inlet", domain: "pipe", systemKind: "domestic_cold_water", flowDirection: "in", position: [-250, 0, 800], direction: [-1, 0, 0], shape: "round", diameter: 25.4 },
              { id: "hot", label: "Hot outlet", domain: "pipe", systemKind: "domestic_hot_water", flowDirection: "out", position: [250, 0, 800], direction: [1, 0, 0], shape: "round", diameter: 25.4 },
            ],
            ...cyl(250, 1200, "z"),
            tagFields: ["mark"],
            source: { kind: "builtin", libraryVersion: "example" },
          },
        },
      ],
    } as never);

    const ahu = equipment.place(ctx, { id: "mep4-ahu", type: "mep4.ahu", level: deck, at: at(4000, 0), mark: "AHU-4" });
    const retGrille = equipment.place(ctx, { id: "mep4-rg", type: "mep4.return-grille", level: deck, at: at(0, 0), mount: "turned_over", mark: "RG-4" });
    const exFan = equipment.place(ctx, { id: "mep4-ef", type: "mep4.exhaust-fan", level: deck, at: at(5000, 3000), mark: "EF-4" });
    const exGrille = equipment.place(ctx, { id: "mep4-eg", type: "mep4.exhaust-grille", level: deck, at: at(1000, 3000), mount: "on_side", mark: "EG-4" });
    const pump = equipment.place(ctx, { id: "mep4-p", type: "mep4.pump", level: deck, at: at(2000, -2000), height: mm(150), mark: "P-4" });
    const heater = equipment.place(ctx, { id: "mep4-wh", type: "mep4.water-heater", level: deck, at: at(2000, -5000), mark: "WH-4" });

    // Return air duct from turned-over register to AHU.
    routes.along(ctx, {
      id: "mep4-ra", level: deck, domain: "duct", size: routes.rect(mm(300), mm(200)),
      system: { id: "mep4-ra-sys", name: "Witness return air", kind: "return_air" },
      from: retGrille.connector("neck"), to: ahu.connector("return"), points: [],
    });
    // Exhaust air duct with elbows from side-mounted grille to exhaust fan.
    routes.along(ctx, {
      id: "mep4-ea", level: deck, domain: "duct", size: routes.round(mm(200)),
      system: { id: "mep4-ea-sys", name: "Witness exhaust air", kind: "exhaust_air" },
      from: exGrille.connector("neck"), to: exFan.connector("inlet"),
      points: [at(2500, 3000), at(2500, 4200), at(4000, 4200), at(4000, 3000)],
    });
    // Heating water supply pipe from circulator pump with an elbow into the AHU coil.
    routes.along(ctx, {
      id: "mep4-hws", level: deck, domain: "pipe", size: routes.pipe(mm(25.4), "copper"),
      system: { id: "mep4-hws-sys", name: "Witness heating water supply", kind: "heating_water_supply" },
      from: pump.connector("out"), to: ahu.connector("hws"),
      points: [at(4000, -2000)],
    });
    // Heating water return pipe leaving the AHU coil.
    routes.along(ctx, {
      id: "mep4-hwr", level: deck, domain: "pipe", size: routes.pipe(mm(25.4), "copper"),
      system: { id: "mep4-hwr-sys", name: "Witness heating water return", kind: "heating_water_return" },
      from: ahu.connector("hwr"), points: [at(4000, 1800)],
    });
    // Domestic cold and hot water pipes connected to the water heater.
    routes.along(ctx, {
      id: "mep4-dcw", level: deck, domain: "pipe", size: routes.pipe(mm(25.4), "copper"),
      system: { id: "mep4-dcw-sys", name: "Witness domestic cold water", kind: "domestic_cold_water" },
      to: heater.connector("cold"), points: [at(0, -5000)],
    });
    routes.along(ctx, {
      id: "mep4-dhw", level: deck, domain: "pipe", size: routes.pipe(mm(25.4), "copper"),
      system: { id: "mep4-dhw-sys", name: "Witness domestic hot water", kind: "domestic_hot_water" },
      from: heater.connector("hot"), points: [at(4500, -5000)],
    });

    documents.exportModel(ctx, { format: "ifc", schema: "IFC4", scope: { level: deck }, fileName: "mep-equipment-ifc4.ifc" });
  },
});
