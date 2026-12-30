import { FRAME_DEPTH_KEY } from "./parameters";
import type { PackClass } from "@permitzip/bim-pack/runtime";

/**
 * The building classes, moved out of the kernel (round 13). Ids, hints and
 * order unchanged, so every classified record keeps its class and
 * recognition answers as before. The kernel lists them just ahead of its
 * fallback `gen.building_element`, so with this add-on on they win, and with
 * it off the element still classifies, draws and bounds.
 */

/**
 * The class of a roof's trim or accessory drawn as a part: a rake, flashing, eave closure, gutter, downspout, skylight or
 * hatch with a shape of its own. A part takes it explicitly (`set_element_class`); nothing is recognised by guessing. It
 * is not `arch.roof` or `arch.sweep`, whose schedules, areas and IFC entities read a roof's outline or a sweep's path.
 */
export const ROOF_PART_CLASS_ID = "arch.roof_part";

export const ARCHITECTURE_CLASSES: readonly PackClass[] = [
  { id: "arch.wall", label: "Walls", discipline: "architecture", ifc: { entity: "IfcWall", typeEntity: "IfcWallType" }, recognize: { elementKinds: ["wall"] } },
  // A prism is a floor by default. Explicit arch.slab and its subclasses
  // already enter floor schedules through the class index. Other classes
  // using this geometry must not also export or schedule as building floors.
  { id: "arch.slab", label: "Floors and slabs", discipline: "architecture", ifc: { entity: "IfcSlab", typeEntity: "IfcSlabType" }, recognize: { elementKinds: ["slab"], where: [{ path: "explicitClassId", op: "absent" }] } },
  { id: "arch.cased_opening", label: "Cased openings", discipline: "architecture", ifc: { entity: "IfcBuildingElementProxy", predefinedType: "USERDEFINED", objectType: "Cased openings" }, recognize: { elementKinds: ["opening"], where: [{ path: "openingType", op: "equals", value: "cased_opening" }] } },
  // A hole with no leaf, glass or trim. It has no product in IFC beyond the opening element every opening writes, so no entity is named here.
  { id: "arch.plain_opening", label: "Plain wall openings", discipline: "architecture", recognize: { elementKinds: ["opening"], where: [{ path: "openingType", op: "equals", value: "opening" }] }, description: "A plain hole in a wall. Schedules list it by its class, as they do doors and windows." },
  { id: "arch.door", label: "Doors", discipline: "architecture", ifc: { entity: "IfcDoor", typeEntity: "IfcDoorType" }, recognize: { elementKinds: ["opening"], where: [{ path: "openingType", op: "equals", value: "door" }] } },
  { id: "arch.sectional_door", label: "Sectional overhead doors", parent: "arch.door", discipline: "architecture", ifc: { entity: "IfcDoor", typeEntity: "IfcDoorType", exportOnly: true }, description: "A sectional overhead door with a fixed headroom, backroom, sideroom and operator service envelope. Generic planning values require project review." },
  { id: "arch.window", label: "Windows", discipline: "architecture", ifc: { entity: "IfcWindow", typeEntity: "IfcWindowType", import: { rule: "kernel.opening", options: { fillDepthField: FRAME_DEPTH_KEY } } }, recognize: { elementKinds: ["opening"], where: [{ path: "openingType", op: "equals", value: "window" }] } },
  { id: "arch.room", label: "Rooms", discipline: "architecture", ifc: { entity: "IfcSpace", predefinedType: "INTERNAL" }, recognize: { elementKinds: ["room"] } },
  { id: "arch.component", label: "Components", discipline: "architecture", ifc: { entity: "IfcFurnishingElement", import: { rule: "kernel.component", options: { category: "furniture" } } }, recognize: { elementKinds: ["component"] } },
  {
    id: "arch.ceiling",
    label: "Ceilings",
    discipline: "architecture",
    // A covering with no predefined type may be floor tiles, insulation or flashing as well as a ceiling: those come in as generic boxes.
    ifc: { entity: "IfcCovering", predefinedType: "CEILING", requiresPredefinedType: true, othersUnclassed: true },
    recognize: { elementKinds: ["ceiling"] },
    description: "Typed horizontal surfaces: flat, sloped, clouds, soffits and open to structure, with what they are made of as an element type.",
  },
  {
    id: "arch.rafter_insulation", label: "Rafter insulation", discipline: "architecture",
    // A covering alone does not identify the roof facet, bounding rafters or end cuts.
    ifc: { entity: "IfcCovering", predefinedType: "INSULATION", exportOnly: true },
    recognize: { elementKinds: ["architecture.rafter_insulation"] },
  },
  // Any IfcRoof: its predefined type says which form it is (written from the form on export), and the import rule takes the forms it draws.
  { id: "arch.roof", label: "Roofs", discipline: "architecture", ifc: { entity: "IfcRoof", typeEntity: "IfcRoofType" }, recognize: { elementKinds: ["architecture.roof"] } },
  // Any IfcStair: its predefined type says which form it is (written from the form on export), and the import rule takes the forms it draws.
  { id: "arch.stair", label: "Stairs", discipline: "architecture", ifc: { entity: "IfcStair", typeEntity: "IfcStairType" }, recognize: { elementKinds: ["architecture.stair"] } },
  {
    id: "arch.sweep", label: "Sweeps and trim", discipline: "architecture",
    // A moulding in a file carries no section and path the sweep could be rebuilt from.
    ifc: { entity: "IfcCovering", predefinedType: "MOLDING", exportOnly: true },
    recognize: { elementKinds: ["architecture.sweep"] },
    description: "A profile swept along a path: cornices, band courses, sills, drips and ridge caps.",
  },
  // A child of the generic model, export only, so an imported plate stays the entity it came in as.
  {
    id: ROOF_PART_CLASS_ID, label: "Roof trim and accessories", discipline: "architecture", parent: "gen.generic_model",
    ifc: { entity: "IfcBuildingElementProxy", typeEntity: "IfcBuildingElementProxyType", exportOnly: true },
    recognize: { elementKinds: ["part"], where: [{ path: "classId", op: "equals", value: ROOF_PART_CLASS_ID }] },
    hiddenAboveCut: "every_plan",
    description: "Roof trim or an accessory drawn as a part: a rake, flashing, eave closure, gutter, downspout, skylight or hatch. As with the roof, a plan cut below it leaves it out.",
  },
  { id: "arch.railing", label: "Railings", discipline: "architecture", ifc: { entity: "IfcRailing", predefinedType: "GUARDRAIL", typeEntity: "IfcRailingType", requiresPredefinedType: true, othersUnclassed: true }, recognize: { elementKinds: ["architecture.railing"] }, description: "Guardrails and handrails along balconies, mezzanines, stairwell openings, and ramps (glass, picket, cable, horizontal bar, or solid)." },
];
