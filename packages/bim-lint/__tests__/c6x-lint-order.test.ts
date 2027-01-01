/**
 * c6x-lint-order: with the trade rules moved into their add-ons (round 6),
 * the rules run in the order, and with the ids, versions, rule packs,
 * severities, titles and reads, they had in batch 5c
 * (`git show 7bfda9c7c:packages/bim-lint/src/rules/index.ts` and its packs).
 * Before the ranks, the add-ons' rules ran after every built-in rule.
 */
import { activeLintRules, ALL_RULES, lintRuleRank } from "../src";
import { BATCH_5C, type Row } from "./c6x-batch-5c-rules";

/** Built-in rules added after batch 5c, in their own group (round 9 J9, rank 1250): they run after the typicals and change no 5c rule. */
const ADDED_AFTER_5C = ["connector-touching-not-joined", "connector-shape-size-mismatch", "connector-end-type-mismatch", "connector-service-mismatch", "connector-misplaced", "drain-over-drainage-units", "large-drain-flat-slope", "sewer-walk"];

/** Add-on rules added in round 14: Mechanical's two route checks (run in its systems group, after its makeup air check) and Structural's footing checks (Structural became first-party, so it runs in every model, last). */
const ADDED_ROUND_14 = ["duct-rated-crossing", "duct-ceiling-clearance", "duct-damper-placeholder", "struct.stem_wall_support", "struct.footing_step", "struct.footing_unsupported", "struct.column_head_contact", "struct.pile_length_required", "struct.footing_outline_invalid", "struct.footing_butt_inactive"];
const BEAM_SECTION = "struct.beam_section_unresolved";
const BEAM_SERVICEABILITY = "struct.beam_serviceability";
/** #1247: Mechanical's opposed-takeoff advice on a level duct, after its route checks (the kernel no longer refuses opposed takeoffs), then its energy code option check, its occupant count check, its service space check and its check that equipment declares clearance for its air. */
const ADDED_OPPOSED_TAKEOFFS = ["duct-opposed-takeoffs", "duct-tap-overhang", "energy-code-option-missing", "occupancy-below-table", "equipment-air-clearance-missing", "equipment-service-space"];

/** Structural's structure-against-structure checks (#1226), its steel connectivity and its column on a beam (#1513): unranked, so they run after its footing check, in the order the add-on gives them. */
const ADDED_STRUCTURE_1226 = ["struct.member_clash", "struct.bearing_length", "struct.beam_end_unsupported", "struct.steel_connectivity", "struct.column_on_beam"];

/** Structural's base plate and anchor rod assembly checks: an error rule and a warning rule under their own ids, unranked, after the column head contact check. */
const ADDED_ANCHOR_ASSEMBLY = ["struct.anchor_assembly_geometry", "struct.anchor_assembly_review"];
// Wood framing: the Structural pack's wall, floor and roof framing checks, then its load path, connector, fire blocking, wall bracing, framing cut, steel wall and deck framing, masonry and foundation layout checks, after the anchor assembly ones.
const ADDED_WALL_FRAMING = ["struct.wall_framing_inputs", "struct.wall_framing_review", "struct.wood_design_review", "struct.wood_member_catalog_review", "struct.floor_framing_inputs", "struct.floor_framing_review", "struct.floor_framing_clash", "struct.roof_framing_inputs", "struct.roof_framing_review", "struct.roof_framing_clash", "struct.gravity_transfer_path", "struct.gravity_transfer_review", "struct.gravity_transfer_coordination", "struct.lateral_load_path", "struct.lateral_review", "struct.lateral_coordination", "struct.wood_connector_check", "struct.wood_connector_review", "struct.fire_blocking_inputs", "struct.fire_blocking_review", "struct.fire_blocking_services", "struct.wall_bracing_inputs", "struct.wall_bracing_length", "struct.lumber_order_open", "struct.wood_panels_open", "struct.wood_purchase_open", "struct.wood_fabrication_open", "struct.wood_engineering_review", "struct.framing_cut_limits", "struct.framing_cut_review", "struct.cfs_wall_inputs", "struct.cfs_wall_review", "struct.cfs_wall_clash", "struct.cfs_wall_path_loads", "struct.cfs_deck_inputs", "struct.cfs_deck_review", "struct.cfs_deck_clash", "struct.masonry_wall_inputs", "struct.masonry_wall_review", "struct.foundation_moved", "struct.foundation_depth_short", "struct.foundation_depth_review", "struct.foundation_check_stale", "struct.roof_uplift_path", "struct.roof_uplift_review"];

/** Plumbing WS-2 (#206) clear-water, backflow taxonomy and code lint rules (IPC 604.8 / 607.3 / 608 / 803.2 / 903.5 / 1003.3, IFGC 402.4 / 408.4 / 501.2). */
const ADDED_PLUMBING_WS2 = [
  "clear-water-in-grease-waste",
  "vtr-air-intake-clearance",
  "water-heater-condensate-neutralizer",
  "closed-water-expansion-tank",
  "gas-appliance-venting-check",
  "water-pressure-prv-required",
  "gas-system-sizing-lint",
  "backflow-protection-missing",
  "backflow-protection-insufficient",
];

/** Electrical photometrics, emergency egress & equipment disconnect rules (IES LM-63 / NFPA 101 / IBC §1008.3.5 / NEC 440.14). */
const ADDED_PHOTOMETRICS = ["photometrics-normal-illuminance", "photometrics-egress-compliance", "photometric-sheet-incomplete", "equipment-missing-disconnect", "electrical.site_spill_light"];

/** Civil storm drainage & site grading rules (first-party Civil add-on, run last after Structural). */
const ADDED_CIVIL = [
  "civil.inlet_overloaded",
  "civil.slope_below_minimum",
  "civil.rim_grade_mismatch",
  "civil.paved_slope_too_flat",
  "civil.turf_slope_too_flat",
  "civil.slope_too_steep",
  "civil.ada_slope_violation",
  "civil.pad_drainage_toward_building",
  "civil.daylight_outside_parcel",
  "civil.water_trapped",
  "civil.road_not_drawn",
  "civil.pool_part_left_over",
  "civil.road_surface_out_of_date",
  "civil.road_junction_broken",
  "civil.terrain_wall_contact",
  "civil.terrain_wall_grade",
  "civil.hgl_surcharge",
  "civil.velocity_out_of_range",
  "civil.pipe_undersized",
  "civil.water_sewer_separation",
  "civil.pipe_insufficient_cover",
  "civil.sanitary_min_slope_velocity",
  "civil.water_velocity_pressure",
  "civil.setback_encroachment",
  "civil.easement_building_conflict",
  "civil.parking_ada_compliance",
  "civil.esc_inlet_protection_missing",
  "civil.esc_perimeter_control_missing",
  "civil.landscape_compliance",
  "civil.swept_path_conflict",
  "civil.swept_path_terrain",
];

/** WS-6 (#210) kernel-neutral governance lint rules: stale linked details and equipment requirements drift. */
const ADDED_WS6 = ["linked-detail-stale", "equipment-requirements-drift"];
/** Print Proof: printed labels that collide on a sheet or land outside their room (documents pack, after the viewport check). */
const ADDED_PRINT_PROOF = ["labels-collide-on-sheet", "label-outside-room"];
/** Phase 5B-2: note leaders that follow something. Appended after every older document rule, so it changes no earlier row. */
const ADDED_LEADER_REFS = ["annotation-leader-unresolved"];
const OPEN_RUN_END = "open-run-end";
const OPEN_PART_CONNECTOR = "open-part-connector";
const ORPHANED_FITTING = "orphaned-fitting";
/** #847: runs through wall openings and floor slabs, listed beside the clash rules they relieve. */
const PENETRATION = "penetration";
/** Two slabs, or two parts of one category, built on one footprint (Mike's idea bank #256): runs after the clash rules. */
const DUPLICATE_FOOTPRINT = "duplicate-footprint";
/** What clash-hard says of a part measured on its outline box: a warning with an id of its own, straight after it. */
const CLASH_OUTLINE = "clash-outline";
/** #81: stored slabs whose openings the writers would now refuse; last of the placement rules. */
const SLAB_OPENING_INVALID = "slab-opening-invalid";

/** Building-envelope & space-convexity lint rules (#304). */
const ADDED_ENVELOPE = [
  "envelope-non-convex-space",
  "envelope-unclosed-space",
  "envelope-missing-space-height",
  "envelope-missing-thermal-data",
  "envelope-opening-geometry",
  "envelope-opening-past-top",
  "envelope-missing-thermal-zone",
];

/** Coordination against linked CAD / vector PDF drawings and linked IFC revision deltas (#834). */
const ADDED_DRAWINGS = ["off-linked-drawing", "linked-copy-delta"];

/** Named wall surface bindings (#416, #561), unbound wall tops short of the structure over them, wall end attachments (#715), wall recesses (#2365) and ceilings through a roof run immediately after the envelope rules, and what passes through a ceiling runs after the last of the group. */
const ADDED_JUNCTIONS = ["wall-junction-target", "wall-junction-coverage", "wall-junction-base-target", "wall-junction-clearance", "wall-floor-junction-clearance", "wall-top-slab-clearance", "wall-top-structure-gap", "wall-end-junction", "wall-recess-fit", "cast-in-host", "ceiling-through-roof", "architecture.stair_arrival", "architecture.wall_rating_metadata", "architecture.continuous_surface_split", "ceiling-no-opening", "ceiling-riser-opening"];

/** The Architecture add-on's door clearance check (MEP and components in a door's swing or landing), in the coordination group after the stair arrival. */
// A typed wall checked against its type's thickness: after the door clearance rules, before the 1300 add-on group.
const ADDED_TYPE_SIZES = ["wall-thickness-differs-from-type"];
/** #2279: constructability-only rules for unsupported long runs, ceiling/suspended parts with no structure above within reach, and elevated openings without edge framing. */
const ADDED_CONSTRUCTABILITY = ["unsupported-run", "ceiling-no-structure-above", "floor-opening-no-edge-framing"];
// Opt-in submittal coverage check (#2303): off by default, ranked at 1299 after the constructability support rules.
const ADDED_SUBMITTAL_MISSING = ["submittal-missing"];
const ADDED_DOOR_CLEARANCE = ["architecture.door_clearance", "architecture.exterior_door_landing", "architecture.door_landing_side"];

/** The Architecture add-on's check that a hollow metal frame was worked for the wall it stands in, after the door clearance rules. */
const HOLLOW_METAL_WALL = "architecture.hollow_metal_wall";

/** The Architecture add-on's check for a door or window rated below its wall (#2324), with the wall type thickness rule before the 1300 group. */
const OPENING_RATING = "architecture.opening_rating_below_wall";

/** The Architecture add-on's constructability fall-hazard check (#2280), unranked after the opening rating check. */
const FALL_HAZARD = "architecture.fall_hazard";

/** The Architecture add-on's opt-in pre-issue check for unconfirmed starter rule-of-thumb / assumed values (#2264), after the opening rating rule. */
const STARTER_ASSUMED_VALUES = "starter-assumed-values";

/** IBC 2021 stair, guard and parking garage geometry rules (#1227), Architecture's add-on rules, run together in this order. */
const ADDED_BUILDING_CODE = [
  "architecture.stair_riser_tread",
  "architecture.stair_width",
  "architecture.stair_landing",
  "architecture.stair_flight_rise",
  "architecture.stair_headroom",
  "architecture.stair_blocked",
  "architecture.guard_height",
  "architecture.garage_clear_height",
  "architecture.garage_vehicle_barrier",
  "architecture.garage_openness",
  "architecture.building_code_unverified",
];

/** Water, air, vapor and thermal barrier checks: Architecture's add-on rules, run together in this order in the coordination group. */
const ADDED_BARRIERS = [
  "barrier-reversed-lap",
  "barrier-short-lap",
  "barrier-gap",
  "barrier-edge-no-end",
  "barrier-open-edge-uphill",
  "barrier-lap-not-sealed",
  "barrier-drawn-other-way",
  "barrier-not-compatible",
  "barrier-install-loop",
  "barrier-piece-missing",
];

/** Plumbing DWV & venting rules added alongside WS-2/WS-3 (IPC 708, 901, 909, 910, 912, 913, 914, 916). */
const ADDED_PLUMBING_DWV_VENTS = [
  "cleanout-required-missing",
  "wet-vent-sizing",
  "circuit-vent-check",
  "island-vent-check",
  "stack-vent-check",
  "unvented-fixture-trap",
  "vent-takeoff-below-centerline",
];

/** Plumbing venting layout rules (#1128: IPC 904.5, 905.2, 905.4, 905.5, 909.1, 909.2, 912.1, 912.2.1, 918; #1176: 706.3, 911), after the WS-2 code rules. */
const ADDED_PLUMBING_VENT_LAYOUT = [
  "trap-arm-length",
  "trap-arm-fall",
  "fixture-drain-vertical-before-vent",
  "wet-vent-order",
  "wet-vent-connections",
  "dry-vent-rise",
  "dry-vent-rise-review",
  "vent-drain-back",
  "air-admittance-valve-check",
  "vent-roof-terminal",
  "vent-roof-review",
  "vent-header-sizing",
  "vent-header-review",
  "common-vent",
];

// Preserve the historical fixture. Both comparisons omit WS-6's linked-detail-stale,
// so the new document rule follows edited-operator-view in the filtered rows.
const LOST_ANCHOR: Row = [
  "annotation-lost-anchor", "warning", "documents", 1, undefined,
  "A dimension that stopped following its element, a tag in a section or elevation that shows none of it, a note, tag or dimension on a 3D view whose element was deleted or is not drawn there, or a note standing outside its view's crop",
];
const NOTE_ABOUT_MISSING: Row = [
  "note-about-missing-element", "warning", "documents", 1, undefined,
  "A text note that names an element that was deleted",
];
const PARALLEL_SUPPLY: Row = [
  "parallel-supply-flow", "warning", "systems", 2, undefined,
  "Stored pipe flow counts from one source on a shared supply header",
];
const WATER_DROP: Row = [
  "water-straight-drop", "info", "systems", 1, undefined,
  "An open domestic water drop turns under its own main",
];
const SAVED_OPERATION: Row = [
  "saved-operation-blocked", "warning", "clearance", 1, undefined,
  "A saved operation is blocked or could not be checked",
];
const WITH_LOST_ANCHOR = BATCH_5C.flatMap((row) => {
  if (row[0] === "dedicated-space-intrusion") return [row, SAVED_OPERATION];
  if (row[0] === "stale-print-before-issue") return [WATER_DROP, row];
  if (row[0] === "edited-operator-view") return [row, LOST_ANCHOR, NOTE_ABOUT_MISSING];
  if (row[0] === "system-without-terminals") return [row, PARALLEL_SUPPLY];
  return [row];
});

describe("c6x-lint-order", () => {
  it("preserves batch 5c order and metadata with the declared rule revisions", () => {
    const now = activeLintRules()
      .filter((r) => r.id !== "feeder-raceway" && r.id !== "fire-alarm-connectivity") // Project modeling threshold, after the load group (#1158); the fire-alarm model-integrity rule, after it.
      .filter((r) => r.id !== BEAM_SECTION && r.id !== BEAM_SERVICEABILITY)
      .filter((r) => !ADDED_AFTER_5C.includes(r.id) && !ADDED_LEADER_REFS.includes(r.id) && !ADDED_ROUND_14.includes(r.id) && !ADDED_DRAWINGS.includes(r.id) && !ADDED_OPPOSED_TAKEOFFS.includes(r.id) && !ADDED_STRUCTURE_1226.includes(r.id) && !ADDED_ANCHOR_ASSEMBLY.includes(r.id) && !ADDED_WALL_FRAMING.includes(r.id) && !ADDED_PLUMBING_WS2.includes(r.id) && !ADDED_PLUMBING_DWV_VENTS.includes(r.id) && !ADDED_PLUMBING_VENT_LAYOUT.includes(r.id) && !ADDED_PHOTOMETRICS.includes(r.id) && r.id !== "electrical.demand_area_review" && r.id !== "electrical.load_evidence" && !ADDED_CIVIL.includes(r.id) && !ADDED_WS6.includes(r.id) && !ADDED_PRINT_PROOF.includes(r.id) && r.id !== OPEN_RUN_END && r.id !== OPEN_PART_CONNECTOR && r.id !== ORPHANED_FITTING && r.id !== PENETRATION && !ADDED_ENVELOPE.includes(r.id) && !ADDED_JUNCTIONS.includes(r.id) && !ADDED_BUILDING_CODE.includes(r.id))
      .filter((r) => r.id !== "client-layout-drift")
      .filter((r) => r.id !== DUPLICATE_FOOTPRINT && r.id !== CLASH_OUTLINE)
      .filter((r) => !ADDED_DOOR_CLEARANCE.includes(r.id) && r.id !== HOLLOW_METAL_WALL && r.id !== OPENING_RATING && r.id !== FALL_HAZARD && r.id !== STARTER_ASSUMED_VALUES)
      .filter((r) => !ADDED_TYPE_SIZES.includes(r.id))
      .filter((r) => !ADDED_CONSTRUCTABILITY.includes(r.id))
      .filter((r) => !ADDED_SUBMITTAL_MISSING.includes(r.id))
      .filter((r) => !ADDED_BARRIERS.includes(r.id))
      .map((r): Row => [r.id, r.severity, r.pack, r.version, r.reads, r.title]);
    expect(activeLintRules().filter((r) => r.id === "feeder-raceway").map(lintRuleRank)).toEqual([710]);
    expect(activeLintRules().filter((r) => r.id === "fire-alarm-connectivity").map(lintRuleRank)).toEqual([720]);
    // Conduit checks are add-on rules between distribution and shared loads.
    // Keep every baseline row intact and check the new rows in place.
    const activeIds = activeLintRules().map(r => r.id);
    expect(activeIds.filter(id => id === "client-layout-drift")).toHaveLength(1);
    expect(activeIds[activeIds.indexOf("load-unserved") - 1]).toBe("client-layout-drift");
    const firstLoad = WITH_LOST_ANCHOR.findIndex(([id]) => id === "load-unserved");
    expect(firstLoad).toBeGreaterThan(0);
    const conduit: readonly Row[] = [
      ["conduit-bend-radius", "error", "electrical", 1, undefined, "Conduit or SE cable bend radius below minimum or unverifiable"],
      ["conduit-size-unlisted", "warning", "electrical", 1, undefined, "Conduit or SE cable segment uses an unlisted trade size"],
      ["conduit-fill", "warning", "electrical", 1, ["service_link", "service_catalog", "determination"], "Assigned conduit exceeds its fill limit or cannot be verified"],
      ["conduit-ampacity-adjustment", "warning", "electrical", 1, ["service_link", "service_catalog", "determination"], "Assigned conduit needs conductor adjustment or neutral review"],
    ];
    // Pin terminal demand, closed linked faces and the full dedicated footprint
    // without changing the historical fixture or relaxing the other fields.
    const expected = WITH_LOST_ANCHOR.map((row): Row => {
      // A framing part through a roof or an exterior wall, any part through a roof, and what stands in a wall's studs.
      // Then parts with cuts, slopes and bends measured as their real shape, and what lies along a slope inside a roof.
      // Circular sections at square ends and parallel barrels use the actual outside radius.
      // Round and oval sections near the clearance are read as a range between what holds them and their sampled corners.
      // A slab part read by its body, a solid part through one no clash. A member part starts none.
      // A pipe through a seated cast-in sleeve uses its bore for the shared phases.
      if (row[0] === "clash-hard") return [row[0], row[1], row[2], 15, row[4], row[5]];
      if (row[0] === "clash-self") return [row[0], row[1], row[2], 3, row[4], row[5]];
      if (row[0] === "clash-soft") return [row[0], row[1], row[2], 15, row[4], row[5]];
      if (row[0] === "clearance-intrusion") return [row[0], row[1], row[2], 4, row[4], "Something inside a part's clearance or an opening's fixed keep-out zone"];
      if (row[0] === "outside-building") return [row[0], row[1], row[2], 12, ["wall", "room", "space"], row[5]];
      if (row[0] === "no-host") return [row[0], row[1], row[2], 4, ["ceiling", "organization"], "A device made for a ceiling, or an air terminal, that is above the ceiling or has no ceiling, slab or roof at its height"];
      if (row[0] === "floating-equipment") return [row[0], row[1], row[2], 9, ["space"], row[5]];
      if (row[0] === "buried-equipment") return [row[0], row[1], row[2], 4, row[4], row[5]];
      // Source edits recheck remote sewers. Only the two missing-protection checks changed which loads qualify.
      if (row[0] === "sewer-floor-needs-pump" || row[0] === "sewer-floor-needs-backwater") return [row[0], row[1], row[2], 2, ["load_point"], row[5]];
      if (row[0] === "sewer-floor-through-backwater" || row[0] === "building-drain-over-capacity" || row[0] === "sewage-pump-inflow-unknown") return [row[0], row[1], row[2], row[3], ["load_point"], row[5]];
      if (row[0] === "sewer-elevation-unverified") return [row[0], row[1], row[2], row[3], ["question"], row[5]];
      // Product impedance can now resolve previously unknown secondary fault current.
      if (row[0] === "aic-below-available") return [row[0], row[1], row[2], 2, row[4], row[5]];
      if (row[0] === "zero-flow-terminal" || row[0] === "view-shows-nothing" || row[0] === "viewport-off-sheet") return [row[0], row[1], row[2], 2, row[4], row[5]];
      if (row[0] === "dedicated-space-intrusion") return [row[0], row[1], row[2], row[3], row[4], "A duct, pipe or other foreign system in the dedicated space for electrical equipment (NEC 110.26(E))"];
      if (row[0] === "unit-sanity") return [row[0], row[1], row[2], 2, row[4], row[5]];
      if (row[0] === "empty-schedule-on-sheet") return [row[0], row[1], row[2], row[3], row[4], "A schedule placed on a sheet with no rows, or one that couldn't be checked"];
      if (row[0] === "title-field-not-printing") return [row[0], row[1], row[2], row[3], row[4], "A sheet field is set but the title block doesn't print it, or it prints the model id, or the title block couldn't be checked"];
      return row;
    });
    const reads = ["part", "part_type", "service_link", "mechanical.control_point"];
    const sequenceReads = [...reads, "mechanical.sequence_step"];
    const controls: readonly Row[] = [
      ["control-point-no-device", "error", "systems", 1, reads, "A control point whose device or equipment section is gone"],
      ["control-point-no-controller", "error", "systems", 1, reads, "A control point with no controller"],
      ["control-terminal-used-twice", "error", "systems", 1, reads, "Two control points on one controller terminal"],
      ["control-object-used-twice", "warning", "systems", 1, reads, "Two control points on one network object"],
      ["control-interlock-source-missing", "error", "systems", 1, reads, "A control point interlocked to a point that is gone"],
      ["control-device-no-point", "warning", "systems", 1, reads, "A sensor or controlled device with no control point"],
      ["sequence-step-reference-gone", "error", "systems", 1, sequenceReads, "A sequence step whose unit, section, point or device is gone"],
      ["sequence-step-no-value", "warning", "systems", 1, sequenceReads, "A sequence step with a live value that is missing"],
      ["sequence-alarm-no-value", "warning", "systems", 1, sequenceReads, "An alarm with no limit or delay"],
      ["sequence-energy-humidity", "warning", "systems", 1, sequenceReads, "Dehumidification setpoint that differs from the unit's EnergyPlus run"],
      ["sequence-energy-economizer", "warning", "systems", 1, sequenceReads, "Economizer limit that differs from the unit's EnergyPlus run"],
      ["sequence-exhaust-over-outdoor", "warning", "systems", 1, sequenceReads, "Exhaust above outdoor air in a unit's design balance"],
    ];
    const planSymbol: Row = ["lighting-control-plan-symbol", "warning", "placement", 1, undefined, "A lighting control with no plan symbol at any detail level"];
    const slabOpening: Row = [SLAB_OPENING_INVALID, "warning", "placement", 1, undefined, "A slab opening outside the slab, duplicated, overlapping another or crossing itself"];
    const symbolReview: Row = ["electrical-plan-symbol-review", "warning", "placement", 2, undefined, "A wall outlet resembling a floor box, a boxed disconnect label or a fixture drawn over a downlight"];
    const controlHost: Row = ["wall-control-host", "warning", "placement", 1, undefined, "A wall lighting control with no attached host"];
    const wallHost: Row = ["wall-receptacle-host", "warning", "placement", 1, undefined, "A wall receptacle with no attached host"];
    const wireReview: Row = ["branch-wire-review", "warning", "electrical", 1, ["determination", "part", "part_type"], "Branch conductors differ from project defaults or exceed the voltage drop target"];
    const ranked = [...expected.slice(0, firstLoad), planSymbol, symbolReview, wallHost, controlHost, ...conduit, ...expected.slice(firstLoad).flatMap((row) => row[0] === "load-voltage-mismatch" ? [row, wireReview] : [row])];
    expect(now).toEqual(ranked.flatMap((row) => row[0] === "makeup-air-tempering-unknown" ? [row, ...controls] : row[0] === "no-host" ? [row, slabOpening] : [row]));
    expect(activeLintRules().filter((r) => conduit.some(([id]) => r.id === id)).map(lintRuleRank)).toEqual([650, 650, 650, 650]);
  });

  it("runs the building-code rules together, in their order", () => {
    const ids = activeLintRules().map((r) => r.id);
    const at = ids.indexOf(ADDED_BUILDING_CODE[0] as string);
    expect(at).toBeGreaterThan(0);
    expect(ids.slice(at, at + ADDED_BUILDING_CODE.length)).toEqual(ADDED_BUILDING_CODE);
  });

  it("runs the barrier checks together, in their order, each with its own version", () => {
    const rules = activeLintRules();
    const at = rules.findIndex((r) => r.id === ADDED_BARRIERS[0]);
    expect(at).toBeGreaterThan(0);
    const group = rules.slice(at, at + ADDED_BARRIERS.length);
    expect(group.map((r) => r.id)).toEqual(ADDED_BARRIERS);
    expect(group.map((r) => [r.pack, r.version])).toEqual(ADDED_BARRIERS.map(() => ["coordination", 1]));
  });

  it("runs the constructability-only support rules together at rank 1298", () => {
    const rules = activeLintRules().filter((r) => ADDED_CONSTRUCTABILITY.includes(r.id));
    expect(rules.map((r) => r.id)).toEqual(ADDED_CONSTRUCTABILITY);
    expect(rules.map((r) => [r.pack, r.version, lintRuleRank(r)])).toEqual([
      ["constructability", 1, 1298],
      ["constructability", 1, 1298],
      ["constructability", 1, 1298],
    ]);
  });

  it("runs the rules added after 5c together, after the typicals' group", () => {
    const ids = activeLintRules().map((r) => r.id);
    const at = ids.indexOf(ADDED_AFTER_5C[0] as string);
    expect(ids.slice(at, at + ADDED_AFTER_5C.length)).toEqual(ADDED_AFTER_5C);
    expect(ids.indexOf("typical-copy-intake-near-exhaust")).toBeLessThan(at);
  });

  it("keeps the built-in rules in that order on their own, with no add-on's rules among them", () => {
    const builtin = new Set(ALL_RULES.map((r) => r.id));
    expect(ALL_RULES.filter((r) => r.id === SAVED_OPERATION[0]).map(lintRuleRank)).toEqual([300]);
    const anchor = ALL_RULES.findIndex((r) => r.id === LOST_ANCHOR[0]);
    expect(ALL_RULES[anchor - 1]?.id).toBe("linked-detail-stale");
    expect(ALL_RULES.filter((r) => r.id === LOST_ANCHOR[0]).map(lintRuleRank)).toEqual([500]);
    expect(ALL_RULES.map((r) => r.id).filter((id) => id !== "client-layout-drift" && !ADDED_AFTER_5C.includes(id) && !ADDED_LEADER_REFS.includes(id) && !ADDED_WS6.includes(id) && !ADDED_PRINT_PROOF.includes(id) && id !== OPEN_RUN_END && id !== OPEN_PART_CONNECTOR && id !== ORPHANED_FITTING && id !== PENETRATION && id !== DUPLICATE_FOOTPRINT && id !== CLASH_OUTLINE && id !== SLAB_OPENING_INVALID && !ADDED_ENVELOPE.includes(id) && !ADDED_JUNCTIONS.includes(id) && !ADDED_DRAWINGS.includes(id) && !ADDED_TYPE_SIZES.includes(id) && !ADDED_CONSTRUCTABILITY.includes(id) && !ADDED_SUBMITTAL_MISSING.includes(id))).toEqual(WITH_LOST_ANCHOR.map(([id]) => id).filter((id) => builtin.has(id)));
    expect(ALL_RULES.map((r) => r.id)).not.toContain("not-fed");
    expect(ALL_RULES.map((r) => r.id)).not.toContain("sewer-floor-needs-pump");
    expect(ALL_RULES.map((r) => r.id)).not.toContain("zone-pressure-off-target");
  });

  it("runs the venting layout rules together, straight after the plumbing code rules, each with its own version", () => {
    const rules = activeLintRules();
    const ids = rules.map((r) => r.id);
    const at = ids.indexOf(ADDED_PLUMBING_VENT_LAYOUT[0] as string);
    expect(ids.slice(at, at + ADDED_PLUMBING_VENT_LAYOUT.length)).toEqual(ADDED_PLUMBING_VENT_LAYOUT);
    expect(ids.indexOf("backflow-protection-insufficient")).toBeLessThan(at);
    expect(ids.indexOf("unvented-fixture-trap")).toBeLessThan(at);
    for (const r of rules.slice(at, at + ADDED_PLUMBING_VENT_LAYOUT.length)) {
      expect(r.version).toBe(({
        "wet-vent-connections": 2, "dry-vent-rise": 2, "air-admittance-valve-check": 2, "vent-roof-terminal": 3,
        "vent-roof-review": 3, "vent-header-sizing": 2,
      } as Record<string, number>)[r.id] ?? 1);
      expect(r.pack).toBe("systems");
      expect(lintRuleRank(r)).toBe(915);
    }
  });

  it("runs round 14's add-on rules where their add-ons' groups run, moving no 5c rule", () => {
    const ids = activeLintRules().map((r) => r.id);
    const tempering = ids.indexOf("makeup-air-tempering-unknown");
    expect(ids.slice(tempering + 1, tempering + 3)).toEqual(["duct-rated-crossing", "duct-ceiling-clearance"]);
    const tail = ["struct.stem_wall_support", "struct.footing_step", "struct.footing_unsupported", ...ADDED_STRUCTURE_1226, "struct.column_head_contact", "struct.pile_length_required", ...ADDED_ANCHOR_ASSEMBLY, ...ADDED_WALL_FRAMING, "struct.footing_outline_invalid", "struct.footing_butt_inactive", BEAM_SECTION, BEAM_SERVICEABILITY, ...ADDED_CIVIL];
    expect(ids.slice(-tail.length)).toEqual(tail);
  });

  it("runs the junction rules together after the envelope group", () => {
    const ids = activeLintRules().map(rule => rule.id);
    const start = ids.indexOf("envelope-missing-thermal-zone") + 1;
    expect(ids.slice(start, start + ADDED_JUNCTIONS.length)).toEqual(ADDED_JUNCTIONS);
  });

  it("runs the wall type thickness rule on its own, after the door clearance rules", () => {
    const rules = activeLintRules();
    const at = rules.findIndex((r) => r.id === ADDED_TYPE_SIZES[0]);
    expect(rules.filter((r) => ADDED_TYPE_SIZES.includes(r.id)).map((r) => [r.id, r.severity, r.pack, r.version, lintRuleRank(r)])).toEqual([
      ["wall-thickness-differs-from-type", "warning", "coordination", 1, 1297],
    ]);
    expect(rules.findIndex((r) => r.id === "architecture.exterior_door_landing")).toBeLessThan(at);
  });

  it("runs the opening rating check after the door clearance rules", () => {
    const rules = activeLintRules();
    expect(rules.filter((r) => r.id === OPENING_RATING).map((r) => [r.id, r.severity, r.pack, r.version, lintRuleRank(r)])).toEqual([
      [OPENING_RATING, "warning", "architecture", 1, 1297],
    ]);
    expect(rules.findIndex((r) => r.id === "architecture.door_landing_side")).toBeLessThan(rules.findIndex((r) => r.id === OPENING_RATING));
  });

  it("runs the fall-hazard constructability check after the opening rating rule", () => {
    const rules = activeLintRules();
    expect(rules.filter((r) => r.id === FALL_HAZARD).map((r) => [r.id, r.severity, r.pack, r.version, lintRuleRank(r)])).toEqual([
      [FALL_HAZARD, "warning", "architecture", 1, Infinity],
    ]);
    expect(rules.findIndex((r) => r.id === OPENING_RATING)).toBeLessThan(rules.findIndex((r) => r.id === FALL_HAZARD));
  });

  it("runs the door clearance rules together, ranked after the stair arrival", () => {
    const rules = activeLintRules();
    const door = rules.filter((r) => ADDED_DOOR_CLEARANCE.includes(r.id));
    expect(door.map((r) => [r.id, r.severity, r.pack, r.version, lintRuleRank(r)])).toEqual([
      ["architecture.door_clearance", "warning", "architecture", 10, 1296],
      ["architecture.exterior_door_landing", "error", "architecture", 8, 1296],
      ["architecture.door_landing_side", "info", "architecture", 2, 1296],
    ]);
    expect(rules.findIndex((r) => r.id === "architecture.stair_arrival")).toBeLessThan(rules.indexOf(door[0]!));
  });

  it("ranks never decrease along the run", () => {
    const ranks = activeLintRules().map(lintRuleRank);
    expect(ranks.every((r, i) => i === 0 || r >= (ranks[i - 1] as number))).toBe(true);
  });
});
