import { FLOOR_WEIGHT_KEY } from "./one-way-floor";
import { STEEL_JOIST_CLASSES, STEEL_JOIST_PARAMETERS } from "./steel-joist";
import type { PackClass, PackParameterSet, ServiceRow } from "@permitzip/bim-pack/runtime";
import { FOOTING_BUTTS_KEY } from "./footing-butt";
import { FOOTING_JOINED_KEY, FOOTING_OUTLINE_KEY, FOOTING_STEPS_KEY, OUTLINE_MAX_VERTICES, STEPS_MAX_CORNERS } from "./footing-outline";
import { ANCHOR_ASSEMBLY_CLASS, PATTERN_MAX_LENGTH, RODS_MAX_LENGTH } from "./anchorage";
import { BLOCKOUTS_MAX_LENGTH } from "./blockouts";
import { WIDE_FLANGE_SECTIONS } from "./sections";
import { CFS_TRUSS_CLASS, WOOD_TRUSS_CLASS } from "./wood-truss";
import { CFS_TRUSS_DATA_PARAM, WOOD_TRUSS_DATA_PARAM } from "./wood-truss-part";
import { PRECAST_SECTIONS } from "./sections-precast";
import { SECTION_DEFINITION_KEY, SECTION_DEFINITION_MAX_LENGTH } from "./sections-stated";
import { framingPartParameters, WALL_FRAMING_CLASS, wallFramingParameters } from "./wood-framing/wall-framing-settings";
import { holeRuleParameters } from "./framing-cuts/hole-rules";
import { FLOOR_FRAMING_CLASS, floorFramingParameters, floorPartParameters } from "./wood-floor/floor-framing-settings";
import { ROOF_FRAMING_CLASS, roofFramingParameters, roofPartParameters } from "./wood-roof/roof-framing-settings";
import { GRAVITY_TRANSFER_CLASS, gravityTransferParameters } from "./gravity-transfer/transfer-settings";
import { CONNECTOR_CATALOG_CLASS, connectorCatalogParameters } from "./connectors/connector-catalog";
import { CONNECTOR_CLASS, connectorParameters } from "./connectors/connector-settings";
import { MEMBER_CATALOG_CLASS, memberCatalogParameters } from "./wood-products/member-catalog";
import { WALL_BRACING_CLASS, wallBracingParameters } from "./wall-bracing/wall-bracing-settings";
import { FIRE_BLOCKING_CLASS, fireBlockingParameters } from "./fire-blocking/fire-blocking-settings";
import { LUMBER_ORDER_CLASS, lumberOrderParameters } from "./lumber-order/lumber-order-settings";
import { WOOD_PANELS_CLASS, woodPanelsParameters } from "./wood-panels/panel-settings";
import { WOOD_ENGINEERING_CLASS, woodEngineeringParameters } from "./wood-engineering/engineering-record";
import { WOOD_PURCHASE_CLASS, woodPurchaseParameters } from "./wood-purchase/purchase-settings";
import { WOOD_FABRICATION_CLASS, woodFabricationParameters } from "./wood-fabrication/fabrication-settings";
import { CFS_FLOOR_CLASS, CFS_ROOF_CLASS, cfsDeckParameters } from "./cfs/cfs-deck-settings";
import { cfsMemberClasses } from "./cfs/cfs-member-classes";
import { cfsSearchParameters } from "./cfs/cfs-search";
import { cfsBuildingParameters } from "./cfs/cfs-building-search";
import { CFS_WALL_CLASS, cfsWallParameters } from "./cfs/cfs-wall-settings";
import { foundationParameters } from "./foundation-layout/foundation-parameters";
import { ROOF_UPLIFT_CLASS, roofUpliftParameters } from "./roof-uplift/roof-uplift-settings";
import { FOUNDATION_DEPTH_CLASS, foundationDepthParameters } from "./foundation-depth/foundation-depth-settings";
import { MASONRY_WALL_CLASS, masonryWallParameters } from "./masonry/masonry-wall-settings";
import { LATERAL_SYSTEM_CLASS, lateralSystemParameters } from "./lateral/lateral-settings";

/**
 * The pack's classes, parameters and service row, as data.
 *
 * Classes are subclasses of the kernel's own rows (`struct.beam`,
 * `struct.column`, `struct.footing`, `arch.slab`) and carry the IFC 4.3 hints the exporter
 * reads. Elements take a class by their explicit `classId`; the class index
 * honours it, so nothing here is recognised by guessing.
 */

/**
 * The class of a frame piece drawn as a part: a column, rafter, base or cap
 * plate, brace rod, purlin or girt of a supplier's frame brought in as part
 * types. A part takes it explicitly (`set_element_class`); nothing is
 * recognised by guessing, so a `generic` part nobody classed stays what it
 * was. It draws under Structure, and the coordination check reads the same
 * answer: such a part is an obstacle to services, as a column or beam is,
 * and starts a clash of its own only where it runs out through a roof or an
 * exterior wall.
 */
export const FRAMING_PART_CLASS_ID = "struct.framing_part";

/** Bare steel deck as its own element. */
export const METAL_DECK_CLASS = "struct.metal_deck";

/** The class of steel cast in concrete that is placed as a part: a tie, hairpin, rod, embedded plate or mesh. Explicit only, as a framing part is. */
export const CAST_IN_PART_CLASS_ID = "struct.cast_in_part";

export const STRUCT_CLASSES: readonly PackClass[] = [
  ...STEEL_JOIST_CLASSES,
  { id: "struct.beam_steel", label: "Steel beams", discipline: "structure", parent: "struct.beam", ifc: { entity: "IfcBeam", predefinedType: "BEAM", typeEntity: "IfcBeamType", import: { rule: "kernel.beam", options: { sectionNameField: "struct.section" } } }, description: "A rolled steel beam placed along a line, with a section from the catalogue." },
  { id: "struct.column_steel", label: "Steel columns", discipline: "structure", parent: "struct.column", ifc: { entity: "IfcColumn", predefinedType: "COLUMN", typeEntity: "IfcColumnType", import: { rule: "kernel.column", options: { sectionNameField: "struct.section" } } }, description: "A rolled steel column placed along a vertical line from its base to its top." },
  { id: "struct.beam_precast", label: "Precast concrete beams", discipline: "structure", parent: "struct.beam", description: "A precast concrete member placed along a line (double tee, inverted tee, L-beam, rectangular beam or spandrel), with its section from the precast catalogue." },
  { id: "struct.column_precast", label: "Precast concrete columns", discipline: "structure", parent: "struct.column", description: "A precast concrete column with its section from the precast catalogue." },
  { id: "struct.footing_pad", label: "Pad footings", discipline: "structure", parent: "struct.footing", ifc: { entity: "IfcFooting", predefinedType: "PAD_FOOTING", typeEntity: "IfcFootingType" }, description: "A spread footing under one column, placed at a point." },
  { id: "struct.pile_cap", label: "Pile caps", discipline: "structure", parent: "struct.footing", ifc: { entity: "IfcFooting", predefinedType: "PILE_CAP", typeEntity: "IfcFootingType" }, description: "A concrete cap that a column bears on, standing on piles below it, placed at a point." },
  { id: "struct.roof_deck", label: "Roof decks", discipline: "structure", parent: "arch.slab", ifc: { entity: "IfcSlab", predefinedType: "ROOF", typeEntity: "IfcSlabType" }, drawsUnder: "structure", description: "A one-way roof deck over an area, spanning between beams in its span direction." },
  { id: "struct.floor_deck", label: "Floor decks", discipline: "structure", parent: "arch.slab", ifc: { entity: "IfcSlab", predefinedType: "FLOOR", typeEntity: "IfcSlabType" }, drawsUnder: "structure", description: "A one-way floor deck over an area, spanning between beams in its span direction." },
  // Not under `arch.slab`: a deck is its own element, on a roof, a floor or a canopy, and stays out of slab schedules and slab tags.
  { id: METAL_DECK_CLASS, label: "Metal decks", discipline: "structure", ifc: { entity: "IfcSlab", predefinedType: "USERDEFINED", typeEntity: "IfcSlabType" }, drawsUnder: "structure", description: "A bare steel deck over an area, for a roof, a floor or a canopy. It spans between beams in its span direction and hands its loads to them, and on to girders, columns and footings." },
  { id: ANCHOR_ASSEMBLY_CLASS, label: "Base plate and anchor rod assemblies", discipline: "structure", parent: "arch.component", ifc: { entity: "IfcPlate", predefinedType: "BASE_PLATE", typeEntity: "IfcPlateType", exportOnly: true }, drawsUnder: "structure", embedded: true, description: "A rectangular base plate with anchor rods at explicit coordinates, placed at a point and turned. Every size, length and embedment is entered by the modeler; nothing is designed or checked against a capacity." },
  // A child of the generic model: it lists and schedules with the parts it came from. Written to IFC as the generic model writes it (an imported plate stays an
  // IfcPlate), and export only: no product of a file comes in as structure because it is a proxy.
  { id: FRAMING_PART_CLASS_ID, label: "Structural framing parts", discipline: "structure", parent: "gen.generic_model", ifc: { entity: "IfcBuildingElementProxy", typeEntity: "IfcBuildingElementProxyType", exportOnly: true }, recognize: { elementKinds: ["part"], where: [{ path: "classId", op: "equals", value: FRAMING_PART_CLASS_ID }] }, drawsUnder: "structure", hiddenAboveCut: true, description: "A frame piece drawn as a part (a column, rafter, base or cap plate, brace rod, purlin or girt of a frame brought in as part types). Services and equipment are checked against it as against a column or beam; it clashes on its own only where it runs out through a roof or an exterior wall." },
  { id: CAST_IN_PART_CLASS_ID, label: "Cast-in steel parts", discipline: "structure", parent: "gen.generic_model", ifc: { entity: "IfcBuildingElementProxy", typeEntity: "IfcBuildingElementProxyType", exportOnly: true, importsStated: true, import: { rule: "kernel.part", options: { category: "generic" } } }, recognize: { elementKinds: ["part"], where: [{ path: "classId", op: "equals", value: CAST_IN_PART_CLASS_ID }] }, drawsUnder: "structure", embedded: true, description: "Steel set in concrete before it is poured and drawn as a part: a tie, hairpin, anchor rod, embedded plate or wire mesh. A section shows it inside the concrete it cuts." },
  { id: WALL_FRAMING_CLASS, label: "Wood wall framing", discipline: "structure", parent: "arch.component", ifc: { entity: "IfcElementAssembly", predefinedType: "USERDEFINED", typeEntity: "IfcElementAssemblyType", exportOnly: true }, drawsUnder: "structure", description: "The wood framing of one straight wall: studs, plates, kings, jacks, headers, sills and cripples, worked out from the wall and its openings every time it is read, from the sizes, spacing and bearing classification the engineer states. Geometry only: nothing is sized or checked for strength. Saved as parts only when a person saves it." },
  { id: FLOOR_FRAMING_CLASS, label: "Wood floor framing", discipline: "structure", parent: "arch.component", ifc: { entity: "IfcElementAssembly", predefinedType: "USERDEFINED", typeEntity: "IfcElementAssemblyType", exportOnly: true }, drawsUnder: "structure", description: "The wood framing of one floor: joists, rims, bands, headers and trimmers at its openings, girders and posts, worked out from the floor and the supports the engineer lists. Stored as parts only when saved." },
  { id: ROOF_FRAMING_CLASS, label: "Wood roof framing", discipline: "structure", parent: "arch.component", ifc: { entity: "IfcElementAssembly", predefinedType: "USERDEFINED", typeEntity: "IfcElementAssemblyType", exportOnly: true }, drawsUnder: "structure", description: "The wood framing of one roof: common and jack rafters, hips, the ridge board or ridge beam and its posts, trimmers, headers and tails at its openings and blocking, worked out from the roof's planes and the walls the engineer lists; or the fit of its manufactured trusses. Stored as parts only when saved." },
  { id: GRAVITY_TRANSFER_CLASS, label: "Gravity load transfer", discipline: "structure", parent: "arch.component", ifc: { entity: "IfcElementAssembly", predefinedType: "USERDEFINED", typeEntity: "IfcElementAssemblyType", exportOnly: true }, drawsUnder: "structure", description: "The gravity load path of the floor and roof framing it lists, under the area loads the engineer states: each member's reactions, what each bearing wall, header and post carries down, and the foundation reactions, worked out from the model every time it is read. Missing supports, discontinuous walls and concentrated loads are reported, not fixed. Bearing is geometric until an engineer's current review verifies it; nothing is sized." },
  { id: LATERAL_SYSTEM_CLASS, label: "Lateral system", discipline: "structure", parent: "arch.component", ifc: { entity: "IfcElementAssembly", predefinedType: "USERDEFINED", typeEntity: "IfcElementAssemblyType", exportOnly: true }, drawsUnder: "structure", description: "A house's lateral load path under the story forces the engineer states: the shear wall lines and their full-height segments, each diaphragm's distribution to them (flexible, or rigid with torsion), collector and chord forces, each segment's overturning and hold-down forces, the chords down through the storeys and the lateral reactions at the footings, worked out from the model every time it is read. Capacities are compared only where the engineer states them; nothing is looked up or sized." },
  { id: CONNECTOR_CLASS, label: "Wood connectors", discipline: "structure", parent: "arch.component", ifc: { entity: "IfcElementAssembly", predefinedType: "USERDEFINED", typeEntity: "IfcElementAssemblyType", exportOnly: true }, drawsUnder: "structure", description: "A library of joist hangers, post bases and caps, hold-downs, straps, ties and anchors as an engineer states them, each with its source, and the framing member ends, posts and shear wall chords they are chosen for. Demands are read from the gravity load transfer and the lateral system on every read and compared with the stated capacities. No rating is built in, and no product is chosen or changed by itself." },
  { id: MEMBER_CATALOG_CLASS, label: "Wood member catalog", discipline: "structure", parent: "arch.component", ifc: { entity: "IfcElementAssembly", predefinedType: "USERDEFINED", typeEntity: "IfcElementAssemblyType", exportOnly: true }, drawsUnder: "structure", description: "Design values from one document as the engineer enters them or loads them from a file the project may use: lumber, LVL, PSL, LSL, glulam or I-joists, which document and revision, on what terms, when they were compared with it, the product's limitations and the maker's hole table. A design copies the record it uses, and reads as stale when the record changes. No values come with the program." },
  { id: CONNECTOR_CATALOG_CLASS, label: "Connector catalog", discipline: "structure", parent: "arch.component", ifc: { entity: "IfcElementAssembly", predefinedType: "USERDEFINED", typeEntity: "IfcElementAssemblyType", exportOnly: true }, drawsUnder: "structure", description: "Records from one manufacturer's document as the engineer enters them or loads them from a file the project may use: which document and revision, on what terms, and each product's capacities, fasteners, sizes, limits and conditions. A connector set copies the records it uses, and says when the catalog changes under it. No values come with the program." },
  { id: FIRE_BLOCKING_CLASS, label: "Fire blocking", discipline: "structure", parent: "arch.component", ifc: { entity: "IfcElementAssembly", predefinedType: "USERDEFINED", typeEntity: "IfcElementAssemblyType", exportOnly: true }, drawsUnder: "structure", description: "Fireblocking of a house's concealed stud spaces by IRC 2021 R302.11, worked out from its wall and floor framing on every read: which places the plates close, the blocks a wall running past a floor needs, and the places the engineer has to decide. Structural blocking, draftstopping and rated penetration firestops are told apart; no fire-resistance rating is stated." },
  { id: WALL_BRACING_CLASS, label: "Wall bracing", discipline: "structure", parent: "arch.component", ifc: { entity: "IfcElementAssembly", predefinedType: "USERDEFINED", typeEntity: "IfcElementAssemblyType", exportOnly: true }, drawsUnder: "structure", description: "A house's prescriptive wall bracing by IRC 2021 R602.10: the braced wall lines the engineer names, each with the length its table gives, checked against the panels, spacing and ends of the walls as they are drawn. An alternative to a designed lateral system, for buildings the section covers." },
  { id: LUMBER_ORDER_CLASS, label: "Lumber order", discipline: "structure", parent: "arch.component", ifc: { entity: "IfcElementAssembly", predefinedType: "USERDEFINED", typeEntity: "IfcElementAssemblyType", exportOnly: true }, drawsUnder: "structure", description: "What an engineer states to buy lumber for wood framing and fire blocking: the sets, the species, grade and treatment of each size, the lengths sold and the saw cut. The lengths to buy and a cutting plan for each stick are worked out from the framing on every read. It draws nothing and changes no framing." },
  { id: WOOD_PANELS_CLASS, label: "Panel layout", discipline: "structure", parent: "arch.component", ifc: { entity: "IfcElementAssembly", predefinedType: "USERDEFINED", typeEntity: "IfcElementAssemblyType", exportOnly: true }, drawsUnder: "structure", description: "How sheathing is laid on wood framing: the panel, its strength axis, stagger and fasteners, as stated with their sources. Every panel, its cuts, the fasteners in it and the panels to buy are worked out from the framing on every read. It judges no strength." },
  { id: WOOD_PURCHASE_CLASS, label: "Wood purchase list", discipline: "structure", parent: "arch.component", ifc: { entity: "IfcElementAssembly", predefinedType: "USERDEFINED", typeEntity: "IfcElementAssemblyType", exportOnly: true }, drawsUnder: "structure", description: "What to buy for wood framing, and what suppliers say it costs: the lumber orders, panel layouts and connector sets it reads, the fastening schedule between members as the engineer states it, and prices with their supplier, date and source. Quantities are worked out on every read. No price is built in." },
  { id: WOOD_ENGINEERING_CLASS, label: "Wood engineering check", discipline: "structure", parent: "arch.component", ifc: { entity: "IfcElementAssembly", predefinedType: "USERDEFINED", typeEntity: "IfcElementAssemblyType", exportOnly: true }, drawsUnder: "structure", description: "One check an engineer keeps in the model: a sawn member at the holes and notches its services make, a group of fasteners loaded off its centre, or a truss analysis. It is run again on every read, and says when it no longer matches what it was saved for. It has no body of its own and is never bought." },
  { id: WOOD_FABRICATION_CLASS, label: "Wood piece list", discipline: "structure", parent: "arch.component", ifc: { entity: "IfcElementAssembly", predefinedType: "USERDEFINED", typeEntity: "IfcElementAssemblyType", exportOnly: true }, drawsUnder: "structure", description: "The pieces to cut for wood framing: each mark with its length, saw angles, seats, wood, hardware and nailing, drawn from the framing on every read, and what was last issued to the shop. A mark covers only pieces with the same cuts." },
  { id: CFS_WALL_CLASS, label: "Steel wall framing", discipline: "structure", parent: "arch.component", ifc: { entity: "IfcElementAssembly", predefinedType: "USERDEFINED", typeEntity: "IfcElementAssemblyType", exportOnly: true }, drawsUnder: "structure", description: "The cold-formed steel framing of one straight wall: tracks, studs, kings, jacks, headers, sills, cripples and bridging, worked out from the wall and its openings on every read. Every section, spacing and load is stated by the engineer, and bearing is stated, never assumed. Members are checked to AISI S100-16 where the project records that edition." },
  { id: CFS_FLOOR_CLASS, label: "Steel floor framing", discipline: "structure", parent: "arch.component", ifc: { entity: "IfcElementAssembly", predefinedType: "USERDEFINED", typeEntity: "IfcElementAssemblyType", exportOnly: true }, drawsUnder: "structure", description: "The cold-formed steel framing of a floor: joists, rim track, headers, trimmers, tails, girders, posts, blocking and bridging, worked out from the floor, its openings and its supports." },
  { id: CFS_ROOF_CLASS, label: "Steel roof framing", discipline: "structure", parent: "arch.component", ifc: { entity: "IfcElementAssembly", predefinedType: "USERDEFINED", typeEntity: "IfcElementAssemblyType", exportOnly: true }, drawsUnder: "structure", description: "The cold-formed steel framing of a roof: rafters, jacks, hips, a ridge that carries them, headers, trimmers, posts, blocking and bridging, worked out from the roof, its openings and its supports." },
  ...cfsMemberClasses(FRAMING_PART_CLASS_ID),
  { id: MASONRY_WALL_CLASS, label: "Masonry wall", discipline: "structure", parent: "arch.component", ifc: { entity: "IfcElementAssembly", predefinedType: "USERDEFINED", typeEntity: "IfcElementAssemblyType", exportOnly: true }, drawsUnder: "structure", description: "The concrete masonry of one straight wall: units in running or stack bond with cut, half and half-high units, movement joints, joint reinforcement, a veneer, lintels, bond beams, grouted cells, bars, dowels and anchor bolts, worked out from the wall and its openings on every read. Units, bars, support and loads are stated by the engineer, and bearing is stated, never assumed. Strength is checked to the edition of TMS 402 the project records." },
  { id: ROOF_UPLIFT_CLASS, label: "Roof uplift path", discipline: "structure", parent: "arch.component", ifc: { entity: "IfcElementAssembly", predefinedType: "USERDEFINED", typeEntity: "IfcElementAssemblyType", exportOnly: true }, drawsUnder: "structure", description: "The wind uplift an engineer states on framed roofs, and a truss supplier's uplift reactions, carried down the gravity transfer's own path to the foundations, less the dead load the engineer allows against it. The net force at each roof connection, stud line and post is worked out on every read. It works out no wind pressure and checks no connection itself." },
  { id: FOUNDATION_DEPTH_CLASS, label: "Foundation depth review", discipline: "structure", parent: "arch.component", ifc: { entity: "IfcElementAssembly", predefinedType: "USERDEFINED", typeEntity: "IfcElementAssemblyType", exportOnly: true }, drawsUnder: "structure", description: "How deep the listed footings bear below the ground beside them, against the frost depth and least depth an engineer states with a source, and the anchor bolts through the sill plates of listed framed walls. Depths and bolts are worked out from the model on every read. A frost depth marked informational checks nothing, and an exception is stated, never assumed." },
  { id: WOOD_TRUSS_CLASS, label: "Wood trusses", discipline: "structure", parent: FRAMING_PART_CLASS_ID, ifc: { entity: "IfcElementAssembly", predefinedType: "TRUSS", typeEntity: "IfcElementAssemblyType", exportOnly: true }, recognize: { elementKinds: ["part"], where: [{ path: `type.param.${WOOD_TRUSS_DATA_PARAM}`, op: "present" }] }, drawsUnder: "structure", drawsJoints: true, description: "A prefabricated wood truss with metal connector plates, made from its shop drawing with building.woodTruss: its chords, webs, plates and bearings, and the reactions and loads its supplier states." },
  { id: CFS_TRUSS_CLASS, label: "Steel trusses", discipline: "structure", parent: FRAMING_PART_CLASS_ID, ifc: { entity: "IfcElementAssembly", predefinedType: "TRUSS", typeEntity: "IfcElementAssemblyType", exportOnly: true }, recognize: { elementKinds: ["part"], where: [{ path: `type.param.${CFS_TRUSS_DATA_PARAM}`, op: "present" }] }, drawsUnder: "structure", drawsJoints: true, description: "A prefabricated cold-formed steel truss, made from its shop drawing with building.steelTruss: its chords, webs and bearings, and the reactions and loads its supplier states." },
];

const MEMBERS = ["struct.beam_steel", "struct.column_steel"];
const SECTIONED = [...MEMBERS, "struct.beam_precast", "struct.column_precast"];
const STRUCTURAL_BEAMS = ["struct.beam_steel", "struct.beam_precast"];
const STEEL_BEAMS = ["struct.beam_steel"];
/** Generic beams too: conceptual steel has no catalogue class. */
const FRAMING_BEAMS = ["struct.beam", "struct.beam_steel", "struct.beam_precast"];

/** Boundary choices are explicit analysis inputs; the pack never infers them from drawn geometry. */
export const STRUCTURAL_BOUNDARY_CONDITIONS = [
  "Fixed–Fixed",
  "Pinned–Pinned",
  "Fixed–Pinned",
  "Pinned–Fixed",
  "Cantilever",
] as const;

const DECKS = [METAL_DECK_CLASS, "struct.roof_deck", "struct.floor_deck"];

const ANCHOR = [ANCHOR_ASSEMBLY_CLASS];
const anchorLength = (key: string, label: string, description: string, property: string): PackParameterSet["parameters"][number] => ({ key, label, classes: ANCHOR, valueType: "quantity", kind: "length", unit: "mm", group: "Anchorage", description, ifc: { pset: "MutinyBIM_Anchorage", property } });
const anchorText = (key: string, label: string, description: string, property: string, maxLength = 200): PackParameterSet["parameters"][number] => ({ key, label, classes: ANCHOR, valueType: "text", maxLength, group: "Anchorage", description, ifc: { pset: "MutinyBIM_Anchorage", property } });
const padText = (key: string, label: string, description: string, property: string, maxLength = 120): PackParameterSet["parameters"][number] => ({ key, label, classes: ["struct.footing"], valueType: "text", maxLength, group: "Structural design", description, ifc: { pset: "MutinyBIM_Structural", property } });
/** What `structural.applyPadFootingAssembly` stores with a pad footing design: a record of the run, never a pass by itself. */
function padDesignParameters(): PackParameterSet["parameters"] {
  return [
    padText("struct.pad_design_id", "Pad design id", "The design id of the struct.pad_footing_assembly run written to this footing.", "PadDesignId", 80),
    padText("struct.pad_design_revision", "Pad design revision", "The input revision of that run.", "PadDesignRevision", 40),
    padText("struct.pad_design_status", "Pad design status", "That run's status (PASS, FAIL, INCOMPLETE INPUTS, UNSUPPORTED, UNVERIFIED). It applies only while the design is not stale: any later edit to the footing, its column or its anchor assembly needs a recheck.", "PadDesignStatus", 40),
    padText("struct.pad_design_fingerprint", "Pad design fingerprint", "sha384 of the calc version and the inputs of that run.", "PadDesignFingerprint", 120),
    padText("struct.pad_design_calc_version", "Pad design calc version", "Version of struct.pad_footing_assembly that ran.", "PadDesignCalcVersion", 20),
    padText("struct.pad_design_geometry", "Pad design geometry digest", "sha384 of the footing, column and anchor assembly geometry the design was written for; a different digest now means the design is stale.", "PadDesignGeometry", 120),
    padText("struct.pad_design_anchor_assembly", "Pad design anchor assembly", "Id of the base plate assembly the design wrote.", "PadDesignAnchorAssembly", 120),
    padText("struct.pad_design_bars", "Pad design bottom bars", "The bottom bars of the design, as x <count> <size>; y <count> <size>. A note: no rebar elements are made.", "PadDesignBars", 60),
    padText("struct.pad_design_sizes", "Pad design sizes", "The sizes the design chose, as compact JSON in the input's units (u: units; bx, by footing plan; h thickness; n, b, tp plate; da rod; sn, sb rod spacing; w weld). The pad footing assembly calc sheet compares the model with them and marks the design STALE when they differ.", "PadDesignSizes", 240),
  ];
}

const WALLS = ["struct.wall", "struct.stem_wall"];
const wallText = (key: string, label: string, description: string, property: string, maxLength: number): PackParameterSet["parameters"][number] => ({ key, label, classes: WALLS, valueType: "text", maxLength, group: "Structural", description, ifc: { pset: "MutinyBIM_Structural", property } });

/** A concrete wall's own values. All typed by the engineer; none defaulted, none computed from a load. */
function wallParameters(): PackParameterSet["parameters"] {
  return [
    wallText("struct.wall_mark", "Wall mark", "The mark the engineer gives this wall (W1, SW2), as typed.", "WallMark", 40),
    { ...wallText("struct.wall_support_id", "Supporting footing", "Element id of the continuous footing this wall stands on. Unset: the wall has no recorded footing.", "SupportingFooting", 80), copyReference: "elementId" },
    { key: "struct.wall_support_mode", label: "Footing relationship", classes: WALLS, valueType: "choice", choices: ["associative", "fixed"], group: "Structural", description: "Associative: the wall's base follows the footing's top elevation. Fixed: the wall stays where it was put and the footing is only recorded.", ifc: { pset: "MutinyBIM_Structural", property: "FootingRelationship" } },
    { key: "struct.wall_alignment", label: "Alignment on footing", classes: WALLS, valueType: "choice", choices: ["center", "left", "right", "offset"], group: "Structural", description: "Where the wall sits across the footing when it was placed: centered, or its left or right face flush with the footing's edge, looking along the wall. A record; the wall's line is the geometry.", ifc: { pset: "MutinyBIM_Structural", property: "FootingAlignment" } },
    { key: "struct.wall_offset_mm", label: "Offset from footing centerline", classes: WALLS, valueType: "quantity", kind: "length", unit: "mm", group: "Structural", description: "How far the wall's centerline sits from the footing's centerline, positive to the left of the footing's direction. Set when the wall is placed off-center by a chosen distance.", ifc: { pset: "MutinyBIM_Structural", property: "FootingOffset" } },
    { key: "struct.wall_fc", label: "Concrete strength (f'c)", classes: WALLS, valueType: "quantity", kind: "stress", unit: "psi", group: "Structural", description: "Specified compressive strength of the concrete, entered by the engineer. Unset means unspecified and prints nothing.", ifc: { pset: "MutinyBIM_Structural", property: "ConcreteStrength" } },
    wallText("struct.wall_reinf_notes", "Reinforcement notes", "The reinforcement the engineer wants noted, as typed (for example the engineer's own bar and spacing note). Never filled in for you and never computed.", "ReinforcementNotes", 200),
  ];
}

/** The assembly's own values: all typed by the modeler, none defaulted, none computed from a load. */
function anchorParameters(): PackParameterSet["parameters"] {
  return [
    anchorLength("struct.plate_thickness_mm", "Plate thickness", "Base plate thickness as entered.", "PlateThickness"),
    anchorLength("struct.plate_hole_diameter_mm", "Plate hole diameter", "Diameter of every rod hole in the plate as entered, at least the rod diameter.", "HoleDiameter"),
    anchorLength("struct.rod_diameter_mm", "Anchor rod diameter", "Nominal anchor rod diameter as entered. Not selected or checked against any load.", "RodDiameter"),
    anchorLength("struct.rod_length_mm", "Anchor rod length", "Overall anchor rod length as entered.", "RodLength"),
    anchorLength("struct.rod_embedment_mm", "Anchor rod embedment", "Embedment below the plate's bearing surface as entered, at most the rod length. Not computed from a capacity.", "RodEmbedment"),
    { key: "struct.rod_count", label: "Anchor rod count (stated)", classes: ANCHOR, valueType: "quantity", kind: "dimensionless", unit: "1", group: "Anchorage", description: "How many rods the author meant; checked against the listed coordinates.", ifc: { pset: "MutinyBIM_Anchorage", property: "RodCount" } },
    anchorText("struct.rod_coordinates", "Anchor rod coordinates", "Rod centres as compact JSON [[x,y],...] in mm, in the plate frame: origin at the plate centre, x along its width, y along its depth, before the plate's rotation.", "RodCoordinates", RODS_MAX_LENGTH),
    anchorText("struct.rod_pattern", "Anchor rod pattern (record)", "How the coordinates were made: a rectangular nx by ny pattern or a custom list. A record only; the coordinates are the geometry.", "RodPattern", PATTERN_MAX_LENGTH),
    { ...anchorText("struct.supported_column_id", "Supported column", "Element id of the column that stands on the plate (any element id; its class is not read).", "SupportedColumn"), copyReference: "elementId" },
    { ...anchorText("struct.supporting_element_id", "Supporting pedestal or footing", "Element id of the concrete the plate bears on (any element id; its class is not read).", "SupportingElement"), copyReference: "elementId" },
    anchorText("struct.plate_material_label", "Plate material (label)", "Free label for the plate material. Not a strength or a grade the program uses.", "PlateMaterial"),
    anchorText("struct.rod_material_label", "Rod material (label)", "Free label for the rod material. Not a strength or a grade the program uses.", "RodMaterial"),
    { key: "struct.pad_design_weld_mm", label: "Column weld size", classes: ANCHOR, valueType: "quantity", kind: "length", unit: "mm", group: "Anchorage", description: "Fillet weld size, column to base plate, written by a pad footing assembly design.", ifc: { pset: "MutinyBIM_Anchorage", property: "ColumnWeldSize" } },
    anchorText("struct.rod_mark", "Rod mark", "Mark the Anchor Rod Schedule lists these rods under.", "RodMark", 40),
  ];
}

/**
 * The `struct.*` parameter set: what the Inspector, schedules, agent tools
 * and IFC export offer on the pack's elements. Equipment weight is the
 * baseline Structural set's existing `struct.operating_weight`, read by the
 * load path, never redefined here.
 */
export const STRUCT_PARAMETER_SET: PackParameterSet = {
  id: "struct.framing",
  label: "Structural framing",
  parameters: [
    ...STEEL_JOIST_PARAMETERS,
    { key: "struct.section", label: "Section", classes: SECTIONED, valueType: "choice", choices: [...WIDE_FLANGE_SECTIONS.map((s) => s.id), ...PRECAST_SECTIONS.map((s) => s.id)], group: "Structural", description: "A wide-flange steel or precast concrete section from the Structural pack's catalogues, or the name of a wide flange given with its own dimensions.", ifc: { pset: "MutinyBIM_Structural", property: "Section" } },
    { key: SECTION_DEFINITION_KEY, label: "Section dimensions", classes: MEMBERS, valueType: "text", maxLength: SECTION_DEFINITION_MAX_LENGTH, group: "Structural", description: "The published dimensions, weight and source of a wide flange the catalogue lacks, as compact JSON in mm, N/m, mm², mm⁴ and mm³. It counts only for the section name it carries. Set with building.column, building.beam or building.setSection by giving section as an object.", ifc: { pset: "MutinyBIM_Structural", property: "SectionDefinition" } },
    { key: "struct.flange_width", label: "Flange width", classes: ["struct.beam_precast"], valueType: "quantity", kind: "length", unit: "mm", group: "Structural", description: "A double tee's flange width where it is cut down or cast wider than its section's nominal width; the stems stay where they are.", ifc: { pset: "MutinyBIM_Structural", property: "FlangeWidth" } },
    { key: "struct.blockouts", label: "Blockouts", classes: ["struct.beam_precast"], valueType: "text", maxLength: BLOCKOUTS_MAX_LENGTH, group: "Structural", description: "Rectangular cuts down through a precast beam from one side face (a double tee's flange blocked out round a column at a tee joint), as compact JSON in mm: along (start to centre), side (left or right looking from start to end), length and depth. Set with building.beam blockouts or building.setBeamBlockouts.", ifc: { pset: "MutinyBIM_Structural", property: "Blockouts" } },
    { key: "struct.grade", label: "Steel grade", classes: MEMBERS, valueType: "choice", choices: ["A992", "A36", "A572 Gr. 50"], group: "Structural", ifc: { pset: "MutinyBIM_Structural", property: "Grade" } },
    { key: "struct.reaction_start", label: "Start-end reaction", classes: STEEL_BEAMS, valueType: "quantity", kind: "force", unit: "N", group: "Annotation", description: "The reaction at the beam's start end, entered by hand or taken from a verified analysis. Never calculated here; unset means unknown, not zero. Shown on the beam key in kips.", ifc: { pset: "MutinyBIM_Structural", property: "StartReaction" } },
    { key: "struct.reaction_end", label: "End-end reaction", classes: STEEL_BEAMS, valueType: "quantity", kind: "force", unit: "N", group: "Annotation", description: "The reaction at the beam's end end. Same rules as the start reaction; each end is its own value and stays with its physical end.", ifc: { pset: "MutinyBIM_Structural", property: "EndReaction" } },
    { key: "struct.reaction_source", label: "Reaction source", classes: STEEL_BEAMS, valueType: "text", group: "Annotation", description: "Where the reactions came from (manual entry, or the analysis run). Kept in the model; never printed.", ifc: { pset: "MutinyBIM_Structural", property: "ReactionSource" } },
    { key: "struct.stud_count", label: "Shear studs", classes: STEEL_BEAMS, valueType: "quantity", kind: "dimensionless", unit: "1", group: "Annotation", description: "Number of headed shear studs on the beam, entered by hand. Unset means unspecified and prints nothing.", ifc: { pset: "MutinyBIM_Structural", property: "StudCount" } },
    { key: "struct.grade_note", label: "Special grade note", classes: MEMBERS, valueType: "text", maxLength: 40, group: "Annotation", description: "An optional note you type for a member that needs a grade other than the project's typical (for example 65 KSI). Not the engineering grade, never filled in for you, and printed only when it has text.", ifc: { pset: "MutinyBIM_Structural", property: "GradeNote" } },
    { key: "struct.connection_start", label: "Start-end connection", classes: STEEL_BEAMS, valueType: "choice", choices: ["shear", "moment"], group: "Annotation", description: "How the beam's start end is classified for annotation. A moment end draws the moment symbol; unset draws nothing. Never inferred from where members meet.", ifc: { pset: "MutinyBIM_Structural", property: "StartConnection" } },
    { key: "struct.connection_end", label: "End-end connection", classes: STEEL_BEAMS, valueType: "choice", choices: ["shear", "moment"], group: "Annotation", description: "How the beam's end end is classified for annotation. Same rules as the start end.", ifc: { pset: "MutinyBIM_Structural", property: "EndConnection" } },
    ...(["start", "end"] as const).flatMap((end): PackParameterSet["parameters"][number][] => [
      { key: `struct.end_condition_${end}`, label: `${end === "start" ? "Start" : "End"}-end condition`, classes: FRAMING_BEAMS, valueType: "choice", choices: ["seated", "free"], group: "Structural design", description: "Said, never inferred. 'seated': this end sits on a seat, so struct.bearing_length measures it even on steel. 'free': a cantilever or open end, not reported.", ifc: { pset: "MutinyBIM_Structural", property: `${end === "start" ? "Start" : "End"}Condition` } },
    ]),
    { key: "struct.separation_group", label: "Separate structure", classes: [...FRAMING_BEAMS, "struct.column", "struct.column_steel", "struct.column_precast"], valueType: "text", maxLength: 40, group: "Structural design", description: "Names the independent structure a member belongs to (either side of a building separation joint). Members with two different names never connect or carry each other, in the load path or the bearing and steel connection checks.", ifc: { pset: "MutinyBIM_Structural", property: "SeparationGroup" } },
    { key: "struct.tos_reference", label: "TOS reference", classes: STEEL_BEAMS, valueType: "text", maxLength: 40, group: "Annotation", description: "The id of the reference top-of-steel the beam is measured from, for a beam that crosses regions or sits where two references apply. Unset: the plan decides, and says so when it cannot.", ifc: { pset: "MutinyBIM_Structural", property: "TosReference" } },
    { key: "struct.footing", copyReference: "elementId", label: "Footing it stands on", classes: ["struct.column"], valueType: "text", maxLength: 80, group: "Annotation", description: "The id of the footing this column's foundation annotation reads, for a column over two footings or one that bears on a footing off its footprint. Unset: the footing directly under the column, when there is exactly one.", ifc: { pset: "MutinyBIM_Structural", property: "AnnotationFooting" } },
    { key: "struct.base_plate", label: "Base plate mark", classes: ["struct.column"], valueType: "text", maxLength: 40, group: "Annotation", description: "The base plate or anchor assembly mark (BP1) printed on the column's foundation annotation, as typed.", ifc: { pset: "MutinyBIM_Structural", property: "BasePlate" } },
    { key: "struct.base_plate_size", label: "Base plate size", classes: ["struct.column"], valueType: "text", maxLength: 40, group: "Annotation", description: "The base plate dimensions printed after its mark, as typed.", ifc: { pset: "MutinyBIM_Structural", property: "BasePlateSize" } },
    { key: "struct.base_note", label: "Foundation note", classes: ["struct.column"], valueType: "text", maxLength: 60, group: "Annotation", description: "An optional note printed under the footing's top elevation, as typed.", ifc: { pset: "MutinyBIM_Structural", property: "FoundationNote" } },
    { key: "struct.elastic_modulus", label: "Elastic modulus (E)", classes: MEMBERS, valueType: "quantity", kind: "stress", unit: "ksi", group: "Structural", description: "Modulus of elasticity E for elastic bending deflection (e.g. 29,000 ksi for ASTM A992 steel per AISC 360).", ifc: { pset: "MutinyBIM_Structural", property: "ElasticModulus" } },
    { key: "struct.section_behavior", label: "Section behavior", classes: SECTIONED, valueType: "choice", choices: ["Non-composite", "Composite"], group: "Structural design", description: "Records whether the member is treated as composite. Selecting Composite records intent only; it does not enable composite design calculations.", ifc: { pset: "MutinyBIM_Structural", property: "SectionBehavior" } },
    { key: "struct.boundary_condition", label: "Boundary condition", classes: SECTIONED, valueType: "choice", choices: [...STRUCTURAL_BOUNDARY_CONDITIONS], group: "Structural design", description: "Explicit analytical end restraint input. It is not inferred from the modeled geometry or connectivity.", ifc: { pset: "MutinyBIM_Structural", property: "BoundaryCondition" } },
    { key: "struct.top_flange_continuously_restrained", label: "Top flange continuously restrained", classes: STEEL_BEAMS, valueType: "boolean", group: "Structural design", description: "Explicit lateral restraint input for steel beam design; unknown remains unset.", ifc: { pset: "MutinyBIM_Structural", property: "TopFlangeContinuouslyRestrained" } },
    { key: "struct.bottom_flange_continuously_restrained", label: "Bottom flange continuously restrained", classes: STEEL_BEAMS, valueType: "boolean", group: "Structural design", description: "Explicit lateral restraint input for steel beam design; unknown remains unset.", ifc: { pset: "MutinyBIM_Structural", property: "BottomFlangeContinuouslyRestrained" } },
    { key: "struct.unbraced_length", label: "Unbraced length (Lb)", classes: STEEL_BEAMS, valueType: "quantity", kind: "length", unit: "mm", group: "Structural design", description: "Explicit positive unbraced length. No bracing or length is inferred from model geometry.", ifc: { pset: "MutinyBIM_Structural", property: "UnbracedLength" } },
    { key: "struct.moment_gradient_factor", label: "Moment gradient factor (Cb)", classes: STEEL_BEAMS, valueType: "quantity", kind: "dimensionless", unit: "1", group: "Structural design", description: "Explicit positive moment gradient factor. No value is inferred from modeled loads.", ifc: { pset: "MutinyBIM_Structural", property: "MomentGradientFactor" } },
    { key: "struct.serviceability.relative_deflection_limit", label: "Relative serviceability limit (L/Δ)", classes: STRUCTURAL_BEAMS, valueType: "quantity", kind: "dimensionless", unit: "1", group: "Structural design", description: "Store the positive denominator; for example, 360 represents L/360. This is a member criterion, not a calculation result.", ifc: { pset: "MutinyBIM_Structural", property: "RelativeDeflectionLimit" } },
    { key: "struct.serviceability.absolute_deflection_limit", label: "Absolute serviceability limit", classes: STRUCTURAL_BEAMS, valueType: "quantity", kind: "length", unit: "mm", group: "Structural design", description: "Explicit positive member-level absolute deflection limit. Project-wide criteria are outside this member setting.", ifc: { pset: "MutinyBIM_Structural", property: "AbsoluteDeflectionLimit" } },
    { key: "struct.serviceability.member_application", label: "Serviceability member application", classes: STRUCTURAL_BEAMS, valueType: "choice", choices: ["floor", "roof_plaster", "roof_nonplaster", "roof_no_ceiling"], group: "Structural design", description: "Explicit member application and ceiling condition used to match firm/project struct.deflection_limits lookup table criteria. Never inferred from geometry or level names.", ifc: { pset: "MutinyBIM_Structural", property: "ServiceabilityMemberApplication" } },
    { key: "struct.serviceability.creep_factor", label: "Creep factor (Kcr)", classes: STRUCTURAL_BEAMS, valueType: "quantity", kind: "dimensionless", unit: "1", group: "Structural design", description: "Explicit nonnegative long-term creep factor Kcr for creep-aware serviceability deflection checks. Steel members default to Kcr = 0 when unset; other materials require an explicit value.", ifc: { pset: "MutinyBIM_Structural", property: "ServiceabilityCreepFactor" } },
    { key: "struct.occupancy", label: "Live load use", classes: DECKS, valueType: "text", group: "Structural", description: "The use the deck's live load comes from (struct.roof_ordinary, office_space).", ifc: { pset: "MutinyBIM_Structural", property: "LiveLoadUse" } },
    { key: "struct.deck_profile", label: "Deck profile", classes: DECKS, valueType: "text", group: "Structural", description: "The deck profile as it should print, e.g. 1.5WR. Entered by the engineer; never inferred.", ifc: { pset: "MutinyBIM_Structural", property: "DeckProfile" } },
    { key: "struct.deck_gauge", label: "Deck gauge", classes: DECKS, valueType: "text", group: "Structural", description: "The gauge number, e.g. 22 (the note adds GA).", ifc: { pset: "MutinyBIM_Structural", property: "DeckGauge" } },
    { key: "struct.deck_type", label: "Deck type", classes: DECKS, valueType: "text", group: "Structural", description: "Type or manufacturer reference, e.g. TYPE \"B\".", ifc: { pset: "MutinyBIM_Structural", property: "DeckType" } },
    { key: "struct.deck_reference", label: "General notes sheet", classes: DECKS, valueType: "text", group: "Structural", description: "The sheet the general notes are on, e.g. S0.02.", ifc: { pset: "MutinyBIM_Structural", property: "DeckNotesSheet" } },
    { key: FLOOR_WEIGHT_KEY, label: "Deck self-weight", classes: [...DECKS, "arch.slab"], valueType: "quantity", kind: "area_load", unit: "psf", group: "Structural", description: "Weight per unit area of this slab or deck alone. The one-way load path counts it as dead load. Leave it blank if unknown.", ifc: { pset: "MutinyBIM_Structural", property: "DeckSelfWeight" } },
    { key: "struct.deck_superimposed_dead", label: "Superimposed dead load", classes: DECKS, valueType: "quantity", kind: "area_load", unit: "psf", group: "Structural", description: "Roofing, insulation, ceiling and anything else the deck always carries.", ifc: { pset: "MutinyBIM_Structural", property: "DeckSuperimposedDeadLoad" } },
    { key: "struct.deck_allowable_load", label: "Allowable total load", classes: DECKS, valueType: "quantity", kind: "area_load", unit: "psf", group: "Structural", description: "The allowable uniform load from the maker's table at the maximum span. Entered by the engineer with its source.", ifc: { pset: "MutinyBIM_Structural", property: "DeckAllowableLoad" } },
    { key: "struct.deck_max_span", label: "Maximum span", classes: DECKS, valueType: "quantity", kind: "length", unit: "mm", group: "Structural", description: "The span the allowable load is for.", ifc: { pset: "MutinyBIM_Structural", property: "DeckMaximumSpan" } },
    { key: "struct.deck_capacity_source", label: "Deck values source", classes: DECKS, valueType: "text", group: "Structural", description: "The table the allowable load, span and self-weight came from: maker, document, edition and page.", ifc: { pset: "MutinyBIM_Structural", property: "DeckCapacitySource" } },
    { key: "struct.deck_instructions", label: "Deck added instruction", classes: DECKS, valueType: "text", group: "Structural", description: "An added instruction printed under the deck note.", ifc: { pset: "MutinyBIM_Structural", property: "DeckInstruction" } },
    { key: "struct.slab_on_deck", label: "On metal deck", classes: ["arch.slab"], valueType: "choice", choices: ["yes"], group: "Structural", description: "Yes on a concrete slab stated to be cast on metal deck, one element for both. Its plan note names the deck. Stated, never worked out; it claims no composite strength.", ifc: { pset: "MutinyBIM_Structural", property: "SlabOnDeck" } },
    ...anchorParameters(),
    ...wallFramingParameters(),
    ...framingPartParameters(FRAMING_PART_CLASS_ID),
    ...floorFramingParameters(),
    ...floorPartParameters(FRAMING_PART_CLASS_ID),
    ...holeRuleParameters(),
    ...roofFramingParameters(),
    ...roofPartParameters(FRAMING_PART_CLASS_ID),
    ...gravityTransferParameters(),
    ...lateralSystemParameters(),
    ...connectorParameters(),
    ...memberCatalogParameters(),
    ...connectorCatalogParameters(),
    ...fireBlockingParameters(),
    ...wallBracingParameters(),
    ...lumberOrderParameters(),
    ...woodPanelsParameters(),
    ...woodPurchaseParameters(),
    ...woodEngineeringParameters(),
    ...woodFabricationParameters(),
    ...cfsWallParameters(),
    ...cfsDeckParameters(FRAMING_PART_CLASS_ID),
    ...cfsSearchParameters(),
    ...cfsBuildingParameters(),
    ...masonryWallParameters(),
    ...foundationDepthParameters(),
    ...roofUpliftParameters(),
    ...foundationParameters(),
    { key: "struct.footing_thickness_mm", label: "Footing thickness", classes: ["struct.footing"], valueType: "quantity", kind: "length", unit: "mm", group: "Structural", description: "Thickness of a concrete footing below its top of footing elevation (a pad footing without one is 18 in.).", ifc: { pset: "MutinyBIM_Structural", property: "FootingThickness" } },
    ...padDesignParameters(),
    { key: FOOTING_OUTLINE_KEY, label: "Footing outline", classes: ["struct.footing"], valueType: "text", maxLength: OUTLINE_MAX_VERTICES * 40, group: "Structural", description: "A footing's own polygon footprint as compact JSON: a list of [x, y] corners in mm in the footing's frame (relative to its position, before its rotation), a simple polygon, concave allowed. Absent: the footing is its width by depth rectangle. Set by building.footing's outline and building.joinFootings. A footing drawn with an outline has the outline's bounding box as its size; a joined footing's size field keeps the survivor's original rectangle, and every reader (plan, 3D, schedule, takeoff, IFC, load path) takes the extent from the outline instead.", ifc: { pset: "MutinyBIM_Structural", property: "FootingOutline" } },
    { key: FOOTING_STEPS_KEY, label: "Footing steps", classes: ["struct.footing"], valueType: "text", maxLength: STEPS_MAX_CORNERS * 40, group: "Structural", description: "A footing whose bottom steps down, as compact JSON: a list of { thicknessMm, outlines } steps in increasing depth. thicknessMm is the depth below the top of footing in mm; outlines is a list of polygons ([x, y] corners in the footing's frame, like the outline) that are that deep. Each step lies inside the one above, so the first is the whole footprint. Concrete is the sum of the slabs between depths, never a single thickness. Set by building.joinFootings when the footings it joins differ in thickness; struct.footing_thickness_mm is then the deepest depth.", ifc: { pset: "MutinyBIM_Structural", property: "FootingSteps" } },
    { key: FOOTING_BUTTS_KEY, copyReference: { idsIn: "pads" }, label: "Butts to", classes: ["struct.footing"], valueType: "text", maxLength: 1200, group: "Structural", description: "The pad footings a strip footing runs into, as { pads: [element ids], tolMm }. A link, not a merge: each footing keeps its own id, mark and schedule row, and the strip's body and concrete leave out the part under each pad (counted once, in the pad), keeping any part deeper than the pad's bottom. Live: editing a pad moves the strip's end. Set by building.buttFooting; released by building.unbuttFooting. States nothing about structural continuity. Not written to IFC: it names element ids, which a re-import replaces, so the file carries the strip's trimmed body instead and a re-imported strip is that trimmed shape, no longer linked." },
    { key: FOOTING_JOINED_KEY, label: "Joined from", classes: ["struct.footing"], valueType: "text", maxLength: 400, group: "Structural", description: "The marks of the footings a join absorbed into this one, kept as a record.", ifc: { pset: "MutinyBIM_Structural", property: "FootingJoinedFrom" } },
    ...wallParameters(),
    { key: "struct.pedestal_height_mm", label: "Pedestal height", classes: ["struct.pedestal"], valueType: "quantity", kind: "length", unit: "mm", group: "Structural", description: "Height of a concrete foundation pedestal from its bottom elevation (its placement offset above its level) to its top. A positive height is required for its body, quantity and bearing.", ifc: { pset: "MutinyBIM_Structural", property: "PedestalHeight" } },
    { key: "struct.pedestal_shape", label: "Pedestal shape", classes: ["struct.pedestal"], valueType: "choice", choices: ["rectangular", "round"], group: "Structural", description: "Plan shape: rectangular (width by depth, turned by its rotation) or round (its width is the diameter). Absent reads as rectangular.", ifc: { pset: "MutinyBIM_Structural", property: "PedestalShape" } },
    { key: "struct.pile_length_mm", label: "Pile length", classes: ["struct.pile"], valueType: "quantity", kind: "length", unit: "mm", group: "Structural", description: "Length from the pile top to its tip. Specify a positive length on the pile or its type for takeoff and IFC export.", ifc: { pset: "MutinyBIM_Structural", property: "PileLength" } },
  ],
};

/** The quantity keys the load path totals, in newtons (the kernel's SI for force). */
export const LOAD_KEYS = { dead: "struct.dead_load", live: "struct.live_load", equipment: "struct.equipment_load" } as const;

/** The network adapter id the gravity-load service names. */
export const LOAD_PATH_ADAPTER_ID = "struct.load_path";
export const GRAVITY_LOAD_SERVICE_ID = "struct.gravity_load";

/** What the gravity load path is, on the service registry. */
export const GRAVITY_LOAD_SERVICE: ServiceRow = {
  id: GRAVITY_LOAD_SERVICE_ID,
  label: "Gravity load path",
  discipline: "structure",
  medium: "structural",
  regime: "structural",
  connector: "member",
  adapter: LOAD_PATH_ADAPTER_ID,
  quantities: [LOAD_KEYS.dead, LOAD_KEYS.live, LOAD_KEYS.equipment],
  asSystem: false,
  asLoad: false,
  ifc: { system: "IfcStructuralAnalysisModel", predefinedType: "LOADING_3D" },
};
