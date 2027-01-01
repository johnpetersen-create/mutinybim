/**
 * Multi-sheet synthetic Commercial Site Plan Showcase ("Sample Commerce Park",
 * 1.500-acre parcel, 100% synthetic data): builds a complete 11-sheet Arch D
 * civil permit set (`C-001` through `C-401`) through `@permitzip/bim-script`:
 * - Projected NAD83 / NAVD88 CRS (EPSG:2283, US survey feet, project zero = 102.00' NAVD88)
 * - Existing Grade LandXML 1.2 TIN + Proposed Grade TIN from feature lines & spot grades + earthwork
 * - 1.500-acre C-2 commercial flex pad-site (6,400 sf building, 28 parking stalls incl. 2 ADA / 1 Van,
 *   1 loading space, curbs, sidewalks, ADA curb ramp, dumpster enclosure, bollards, 24' fire lane,
 *   3 easements, qualifying open space, and 40' fire-apparatus swept path)
 * - Water, 8" DIP fire main (hydrants/PIV/FDC), sanitary sewer (manholes/cleanouts), and storm drainage
 *   (catchments, Kirpich Tc, 10-yr Rational/IDF pipe capacity, FHWA HEC-22 HGL/EGL, inlet curve, TR-55 detention)
 * - Phased Erosion & Sediment Control (Phase 1 Clearing/Grading & Phase 2 Final Stabilization)
 * - Landscaping compliance, live Plant Schedule, and Exterior Site Photometrics (BUG U0 full-cutoff LED)
 * - Reusable parametric Civil Standard Detail & Narrative Library (`civil.placeStandardDetail` & `civil.placeNarrativeBlock`)
 *
 * Run it: `npm run demo:civil` (interactive showcase + PDF export),
 * `npm run example -- civil-site`, or paste to an assistant connected to MutinyBIM MCP.
 */
import {
  building,
  civil,
  defineScript,
  documents,
  electrical,
  parts,
  routes,
  units,
  type ScriptContext,
} from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
const mm = units.mm;
const FT_MM = 304.8;
const xy = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const ptMm = (xFt: number, yFt: number) => ({ x: Math.round(xFt * FT_MM), y: Math.round(yFt * FT_MM) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [xy(x0, y0), xy(x1, y0), xy(x1, y1), xy(x0, y1)];
const rectMm = (x0: number, y0: number, x1: number, y1: number) => [ptMm(x0, y0), ptMm(x1, y0), ptMm(x1, y1), ptMm(x0, y1)];

const PROJECT_BASE_ELEV_FT = 102.0; // Project z = 0' corresponds to 102.00' NAVD88 (FFE)

/**
 * Existing Grade LandXML 1.2 TIN spanning [-15..285] x [-15..257] ft in project elevations
 * (sloping gently from +1.8' at NE [103.8' NAVD88] down to -3.8' at NW/SW [98.2' NAVD88]).
 */
const EXISTING_LANDXML = `<?xml version="1.0"?>
<LandXML version="1.2">
  <Units><Imperial linearUnit="foot"/></Units>
  <Surfaces>
    <Surface name="Existing Grade">
      <Definition surfType="TIN">
        <Pnts>
          <P id="1">-15 -15 -2.4</P>
          <P id="2">135 -15 -1.1</P>
          <P id="3">285 -15 0.2</P>
          <P id="4">-15 120 -3.1</P>
          <P id="5">135 120 -0.8</P>
          <P id="6">285 120 1.0</P>
          <P id="7">-15 257 -3.8</P>
          <P id="8">135 257 -1.6</P>
          <P id="9">285 257 1.8</P>
        </Pnts>
        <Faces>
          <F>1 2 5</F><F>1 5 4</F>
          <F>2 3 6</F><F>2 6 5</F>
          <F>4 5 8</F><F>4 8 7</F>
          <F>5 6 9</F><F>5 9 8</F>
        </Faces>
      </Definition>
    </Surface>
  </Surfaces>
</LandXML>`;

function placeTopLeft(
  ctx: ScriptContext,
  sheetId: string,
  viewId: string,
  xMm: number,
  yMm: number,
  title?: "with_line" | "no_scale" | "no_line" | "number_only" | "none",
) {
  const sz = documents.printedSize(ctx, viewId);
  const cx = xMm + sz.widthMm / 2;
  const cy = yMm + sz.heightMm / 2;
  documents.place(ctx, sheetId, viewId, { x: mm(cx), y: mm(cy) }, undefined, title);
  return { xMm, yMm, widthMm: sz.widthMm, heightMm: sz.heightMm, rightMm: xMm + sz.widthMm, bottomMm: yMm + sz.heightMm };
}

function makeSimplePart(
  name: string,
  typeName: string,
  category: "generic" | "plumbing_fixture" | "pipe_accessory" | "lighting_fixture",
  dims: { readonly l: number; readonly w: number; readonly h: number; readonly cylinder?: boolean },
) {
  const b = parts.part(name, { type: typeName, category });
  if (dims.cylinder) {
    b.cylinder({ diameter: ft(dims.l), height: ft(dims.h) });
    const r = Math.round((dims.l * FT_MM) / 2);
    b.planSymbol([
      { kind: "circle", center: [0, 0], radius: r },
      { kind: "line", from: [-r, 0], to: [r, 0] },
      { kind: "line", from: [0, -r], to: [0, r] },
    ]);
  } else {
    b.box({ length: ft(dims.l), width: ft(dims.w), height: ft(dims.h) });
    const lMm = Math.round(dims.l * FT_MM);
    const wMm = Math.round(dims.w * FT_MM);
    b.planSymbol([
      { kind: "rect", center: [0, 0], size: [lMm, wMm] },
      { kind: "line", from: [-lMm / 2, -wMm / 2], to: [lMm / 2, wMm / 2] },
      { kind: "line", from: [-lMm / 2, wMm / 2], to: [lMm / 2, -wMm / 2] },
    ]);
  }
  return b.build();
}

export default defineScript({
  kind: "layout",
  reads: {
    all: true,
    calc: [
      "civil.earthwork_balance",
      "civil.time_of_concentration",
      "civil.hec22_hgl",
      "civil.inlet_capacity",
      "civil.design_storm",
      "civil.detention_routing",
      "civil.fire_flow",
      "civil.utility_demand",
      "civil.pressure_hydraulics",
      "civil.sanitary_hydraulics",
      "civil.site_statistics",
      "civil.esc_quantities",
      "civil.landscape_compliance",
      "civil.swept_path",
      "electrical.photometrics_site",
    ],
  },
  parameters: {},
  notes: {
    publicNote:
      "Builds the 11-sheet synthetic Sample Commerce Park (1.500-acre) commercial site plan permit set (C-001 through C-401) using live civil grading, utilities, storm hydraulics, E&SC, landscaping, photometrics, and parametric standard detail/narrative libraries.",
  },
  run(ctx) {
    ctx.label("Sample Commerce Park — 11-Sheet Commercial Site Plan Showcase (C-001..C-401)");

    // 1. Project parameters, levels, phases, construction stages & projected CRS (NAD83 / NAVD88).
    documents.setProjectParameters(ctx, {
      project_name: "SAMPLE COMMERCE PARK",
      project_number: "SCP-2026-01",
      firm_name: "SYNTHETIC CIVIL ENGINEERING",
    });

    const siteLevel = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const roofLevel = building.level(ctx, { name: "Roof", elevation: ft(18) });

    ctx.edit({ type: "create_phase", phaseId: "phase-esc-1", name: "E&SC Phase 1 — Clearing & Grading", after: "phase-existing" });
    ctx.edit({ type: "create_phase", phaseId: "phase-esc-2", name: "E&SC Phase 2 — Stabilization", after: "phase-esc-1" });
    ctx.edit({ type: "add_construction_stage", stageId: "esc-stage-1", name: "Phase 1 — Clearing & Grading", order: 1 });
    ctx.edit({ type: "add_construction_stage", stageId: "esc-stage-2", name: "Phase 2 — Final Stabilization", order: 2 });

    building.setSiteCrs(ctx, {
      crsCode: "EPSG:2283",
      crsLabel: "NAD83 / State Plane North (ftUS)",
      horizontalDatum: "NAD83",
      verticalDatum: "NAVD88",
      linearUnit: "ftUS",
      gridScaleFactor: 0.99995,
      projectBaseElevation: ft(PROJECT_BASE_ELEV_FT),
      benchmarks: [
        {
          id: "bm-1",
          name: "BM-1",
          elevation: ft(100.0),
          description: "Synthetic brass disk at SW corner Sample Commerce Blvd",
        },
      ],
    });

    // 2. Parcel (270' x 242' = 65,340 ft² = 1.500 acres), setbacks, easements, building, parking, drives & open space.
    const parcelId = civil.siteZone(ctx, {
      id: "parcel-lot-1",
      name: "Lot 1 — Sample Commerce Park",
      purpose: "civil.parcel",
      level: siteLevel,
      outline: rect(0, 0, 270, 242),
      values: {
        "civil.soil_series": "Synthetic Silt Loam",
        "civil.soil_hsg": "B",
        "civil.soil_k_factor": 0.30,
        "civil.water_table_depth_ft": 6.5,
      },
    });
    civil.setZoningRequirements(ctx, parcelId, {
      parcelNumber: "SCP-LOT-01",
      zoningDistrict: "C-2",
      deedRef: "SYN-PLAT-01",
      maxFar: 0.40,
      maxImperviousPct: 75,
      minOpenSpacePct: 20,
      iteLandUseCode: "710",
      parkingRatioPer1000Sf: 3.0,
      requiredLoadingSpaces: 1,
      frontSetback: ft(25),
      sideSetback: ft(15),
      rearSetback: ft(20),
    });

    civil.siteZone(ctx, {
      id: "setback-c2",
      name: "C-2 Building Setback Envelope",
      purpose: "civil.setback",
      level: siteLevel,
      outline: rect(15, 25, 255, 222),
    });

    // Commercial Flex Building: 100' x 64' = 6,400 ft² at X [85..185], Y [116..180], FFE = 0' (102.00' NAVD88).
    const bldgSlabId = building.floor(ctx, {
      id: "slab-bldg-l1",
      level: siteLevel,
      points: rect(85, 116, 185, 180),
      thickness: inch(6),
      baseOffset: ft(0),
      mark: "BLDG-1",
    });
    for (const w of [
      { id: "w-bldg-s", from: xy(85, 116), to: xy(185, 116) },
      { id: "w-bldg-e", from: xy(185, 116), to: xy(185, 180) },
      { id: "w-bldg-n", from: xy(185, 180), to: xy(85, 180) },
      { id: "w-bldg-w", from: xy(85, 180), to: xy(85, 116) },
    ]) {
      building.wall(ctx, { id: w.id, level: siteLevel, from: w.from, to: w.to, thickness: inch(10), height: ft(18) });
    }
    building.floor(ctx, {
      id: "slab-bldg-roof",
      level: roofLevel,
      points: rect(85, 116, 185, 180),
      thickness: inch(6),
      baseOffset: ft(0),
      mark: "ROOF-1",
    });

    // Parking Bays (28 stalls total: 26 std + 2 ADA incl. 1 Van + 1 Loading space; req >= 20 stalls).
    civil.siteZone(ctx, {
      id: "park-south",
      name: "South Visitor Parking Bay",
      purpose: "civil.parking_bay",
      level: siteLevel,
      outline: rect(36, 36, 210, 74),
      values: {
        "civil.stall_type": "mixed",
        "civil.stall_count": 22,
        "civil.ada_stall_count": 2,
        "civil.ada_van_stall_count": 1,
        "civil.loading_space_count": 0,
      },
    });
    civil.siteZone(ctx, {
      id: "park-east",
      name: "East Staff & Loading Bay",
      purpose: "civil.parking_bay",
      level: siteLevel,
      outline: rect(202, 100, 240, 184),
      values: {
        "civil.stall_type": "mixed",
        "civil.stall_count": 6,
        "civil.ada_stall_count": 0,
        "civil.ada_van_stall_count": 0,
        "civil.loading_space_count": 1,
      },
    });

    // Paved Driveways, 24' West Fire Lane & Concrete Entry Sidewalk.
    civil.siteZone(ctx, { id: "pave-entry-drive", name: "Main Entry & South Drive Aisle", purpose: "civil.pavement_area", level: siteLevel, outline: rect(36, 74, 240, 104) });
    civil.siteZone(ctx, { id: "pave-fire-west", name: "24' West Fire Lane", purpose: "civil.pavement_area", level: siteLevel, outline: rect(36, 104, 62, 200) });
    civil.siteZone(ctx, { id: "pave-entry-apron", name: "South Street Entry Apron", purpose: "civil.pavement_area", level: siteLevel, outline: rect(112, 0, 142, 36) });
    civil.siteZone(ctx, { id: "walk-entry-south", name: "South Entry Concrete Sidewalk", purpose: "civil.sidewalk", level: siteLevel, outline: rect(85, 104, 185, 116) });

    // 3 Easements (zero conflicts with building).
    civil.siteZone(ctx, {
      id: "easm-pue-south",
      name: "15' South Public Utility Easement",
      purpose: "civil.easement",
      level: siteLevel,
      outline: rect(0, 0, 270, 15),
      values: {
        "civil.easement_type": "public_utility",
        "civil.easement_grantee": "Sample Municipal Utility",
        "civil.easement_width_ft": 15,
        "civil.instrument_ref": "SYN-DB 101 / PG 14",
      },
    });
    civil.siteZone(ctx, {
      id: "easm-fire-west",
      name: "24' Fire Lane & Emergency Access Easement",
      purpose: "civil.easement",
      level: siteLevel,
      outline: rect(36, 25, 62, 200),
      values: {
        "civil.easement_type": "fire_lane",
        "civil.easement_grantee": "Sample Fire District",
        "civil.easement_width_ft": 24,
        "civil.instrument_ref": "SYN-DB 101 / PG 18",
      },
    });
    civil.siteZone(ctx, {
      id: "easm-swm-nw",
      name: "NW Stormwater Detention Easement",
      purpose: "civil.easement",
      level: siteLevel,
      outline: rect(15, 200, 92, 236),
      values: {
        "civil.easement_type": "stormwater",
        "civil.easement_grantee": "Sample Commerce POA",
        "civil.easement_width_ft": 36,
        "civil.instrument_ref": "SYN-DB 101 / PG 22",
      },
    });

    // Qualifying Open Space (~18,400 ft² = 28.2% > 20% minimum).
    civil.siteZone(ctx, { id: "open-north-buffer", name: "North Buffer & Detention Lawn", purpose: "civil.open_space", level: siteLevel, outline: rect(15, 202, 255, 240), values: { "civil.open_space_type": "detention_basin" } });
    civil.siteZone(ctx, { id: "open-west-buffer", name: "West Perimeter Green Buffer", purpose: "civil.open_space", level: siteLevel, outline: rect(2, 20, 32, 200), values: { "civil.open_space_type": "landscape_buffer" } });
    civil.siteZone(ctx, { id: "open-east-buffer", name: "East Perimeter Green Buffer", purpose: "civil.open_space", level: siteLevel, outline: rect(244, 20, 268, 200), values: { "civil.open_space_type": "landscape_buffer" } });

    // 3. Existing Grade TIN, Feature Lines, Spot Elevations, Proposed Grade TIN & Earthwork.
    civil.importLandXml(ctx, { landXml: EXISTING_LANDXML, level: siteLevel });
    ctx.edit({ type: "set_element_phases", ids: ["gs-existing-grade", parcelId], phaseCreated: "phase-existing" });

    const padFlId = civil.featureLine(ctx, {
      id: "fl-building-pad",
      name: "Building Pad FFE 102.00'",
      role: "building_pad",
      closed: true,
      level: siteLevel,
      vertices: [
        { ...xy(85, 116), elevation: ft(0.0), label: "FFE" },
        { ...xy(185, 116), elevation: ft(0.0), label: "FFE" },
        { ...xy(185, 180), elevation: ft(0.0), label: "FFE" },
        { ...xy(85, 180), elevation: ft(0.0), label: "FFE" },
      ],
    });
    const adaWalkFlId = civil.featureLine(ctx, {
      id: "fl-ada-route",
      name: "ADA Accessible Entry Route",
      role: "ada_route",
      level: siteLevel,
      vertices: [
        { ...xy(135, 116), elevation: ft(0.0), label: "FFE" },
        { ...xy(135, 104), gradePctFromPrev: -1.8, label: "TW" },
        { ...xy(135, 74), gradePctFromPrev: -1.5, label: "ADA" },
      ],
    });
    const curbSouthFlId = civil.featureLine(ctx, {
      id: "fl-curb-south",
      name: "South Parking Perimeter Curb",
      role: "curb_top",
      level: siteLevel,
      vertices: [
        { ...xy(36, 36), elevation: ft(-1.4), label: "TC" },
        { ...xy(120, 36), elevation: ft(-1.1), label: "TC" },
        { ...xy(210, 36), elevation: ft(-0.8), label: "TC" },
        { ...xy(210, 74), elevation: ft(-0.6), label: "TC" },
      ],
    });
    const curbWestFlId = civil.featureLine(ctx, {
      id: "fl-curb-west",
      name: "West Fire Lane Curb",
      role: "curb_top",
      level: siteLevel,
      vertices: [
        { ...xy(36, 36), elevation: ft(-1.4), label: "TC" },
        { ...xy(36, 120), elevation: ft(-1.8), label: "TC" },
        { ...xy(36, 200), elevation: ft(-2.4), label: "TC" },
      ],
    });
    const swaleFlId = civil.featureLine(ctx, {
      id: "fl-detention-swale",
      name: "North Drainage Swale to Detention Basin",
      role: "swale",
      level: siteLevel,
      vertices: [
        { ...xy(225, 208), elevation: ft(-1.2), label: "HP" },
        { ...xy(135, 212), elevation: ft(-2.2), label: "SW" },
        { ...xy(56, 216), elevation: ft(-3.6), label: "LP" },
      ],
    });

    const spotNe = civil.spotElevation(ctx, { id: "spot-fg-ne", role: "grade", ...xy(238, 194), elevation: ft(-0.3), basis: "design", label: "FG", level: siteLevel });
    const spotNw = civil.spotElevation(ctx, { id: "spot-fg-nw", role: "grade", ...xy(24, 228), elevation: ft(-3.6), basis: "design", label: "LP", level: siteLevel });
    const spotSw = civil.spotElevation(ctx, { id: "spot-me-sw", role: "meet", ...xy(12, 16), elevation: ft(-2.3), basis: "survey", label: "ME", level: siteLevel });
    const spotTc = civil.spotElevation(ctx, { id: "spot-tc-entry", role: "top_of_curb", ...xy(168, 104), elevation: ft(-0.22), basis: "design", label: "TC", level: siteLevel });

    const proposedSurfaceId = civil.buildGradingSurface(ctx, {
      id: "gs-proposed-grade",
      name: "Proposed Grade",
      role: "proposed",
      level: siteLevel,
      featureLineIds: [padFlId, adaWalkFlId, curbSouthFlId, curbWestFlId, swaleFlId],
      spotElevationIds: [spotNe, spotNw, spotSw, spotTc],
      compositeBaseSurfaceId: "gs-existing-grade",
    });

    const earthwork = civil.earthwork(ctx, {
      existingId: "gs-existing-grade",
      proposedId: proposedSurfaceId,
      topsoilDepth: inch(6),
      cutShrinkFactor: 0.85,
      fillSwellFactor: 1.15,
    });
    const padCenter = building.surfaceElevation(ctx, { ...xy(135, 148), elementId: proposedSurfaceId });

    // Fire Apparatus Swept Path Centerline (40' Ladder Truck: South Entry -> West Fire Lane -> North Turnout).
    const sweptFlId = civil.featureLine(ctx, {
      id: "fl-swept-fire",
      name: "40' Fire Apparatus Access Route",
      role: "swept_path",
      closed: false,
      level: siteLevel,
      vertices: [
        { ...xy(127, 10), elevation: ft(-1.2) },
        { ...xy(127, 88), elevation: ft(-0.8) },
        { ...xy(49, 88), elevation: ft(-1.5) },
        { ...xy(49, 188), elevation: ft(-2.2) },
      ],
    });
    const sweptPath = civil.sweptPath(ctx, { vehicle: "fire_apparatus", featureLineId: sweptFlId, clearanceBufferFt: 2.0 });

    // 4. Storm Drainage Network routed 100% outside building footprint:
    //    CI-1 & CI-2 (south drive aisle) -> SMH-1 (72, 88) -> SMH-2 (58, 168) <- CI-3 (42, 150) -> OF-1 (66, 218)
    civil.layoutStorm(ctx, {
      name: "Storm",
      level: siteLevel,
      idPrefix: "sd-",
      structures: [
        { name: "CI-1", kind: "catchBasin", ...xy(158, 72), rim: ft(-0.9), width: ft(4), sump: ft(-6.0) },
        { name: "CI-2", kind: "catchBasin", ...xy(206, 94), rim: ft(-0.5), width: ft(4), sump: ft(-5.6) },
        { name: "CI-3", kind: "catchBasin", ...xy(42, 150), rim: ft(-1.8), width: ft(4), sump: ft(-7.2) },
        { name: "SMH-1", kind: "manhole", ...xy(72, 88), rim: ft(-1.3), width: ft(4), sump: ft(-6.6) },
        { name: "SMH-2", kind: "manhole", ...xy(58, 168), rim: ft(-2.0), width: ft(4), sump: ft(-7.5) },
        { name: "OF-1", kind: "outfall", ...xy(66, 218), rim: ft(-3.6), width: ft(4), sump: ft(-8.0) },
      ],
      pipes: [
        { name: "ST-101", from: "CI-1", to: "SMH-1", diameter: inch(15), startInvert: ft(-5.2), endInvert: ft(-6.1) },
        { name: "ST-102", from: "CI-2", to: "SMH-1", diameter: inch(15), startInvert: ft(-4.8), endInvert: ft(-6.1) },
        { name: "ST-103", from: "SMH-1", to: "SMH-2", diameter: inch(18), startInvert: ft(-6.3), endInvert: ft(-7.1) },
        { name: "ST-104", from: "CI-3", to: "SMH-2", diameter: inch(15), startInvert: ft(-6.6), endInvert: ft(-7.0) },
        { name: "ST-105", from: "SMH-2", to: "OF-1", diameter: inch(18), startInvert: ft(-7.2), endInvert: ft(-7.75) },
      ],
    });
    const ci1Id = "sd-st-storm-ci-1";
    const ci2Id = "sd-st-storm-ci-2";
    const ci3Id = "sd-st-storm-ci-3";
    const smh1Id = "sd-st-storm-smh-1";
    const smh2Id = "sd-st-storm-smh-2";
    const of1Id = "sd-st-storm-of-1";
    const stormSysId = "sd-sys-storm";
    ctx.edit({ type: "set_element_values", elementIds: [stormSysId], values: { "civil.design_intensity": 4.8, "civil.min_slope": 0.5 } });
    ctx.edit({ type: "set_element_values", elementIds: [ci1Id, ci2Id, ci3Id], values: { "civil.inlet_capacity": 4.5 } });

    // Drainage Catchments (C-1 South Lot -> CI-1, C-2 Bldg & East Lot -> CI-2, C-3 West/North -> CI-3).
    const catchments = [
      { id: "catch-c1", name: "C-1 South Parking Lot", outline: rectMm(36, 15, 200, 106), servedBy: ci1Id, surface: "paved" },
      { id: "catch-c2", name: "C-2 Building Roof & East Apron", outline: rectMm(85, 106, 255, 200), servedBy: ci2Id, surface: "paved" },
      { id: "catch-c3", name: "C-3 West Fire Lane & Buffer", outline: rectMm(10, 106, 85, 225), servedBy: ci3Id, surface: "lawn_heavy_average" },
    ];
    for (const c of catchments) {
      ctx.edit({ type: "create_zone", zoneId: c.id, name: c.name, purpose: "drainage_catchment", outline: { levelId: siteLevel, outline: c.outline }, servedBy: c.servedBy });
      ctx.edit({ type: "set_element_class", elementIds: [c.id], classId: "civil.catchment" });
      ctx.edit({ type: "set_element_values", elementIds: [c.id], values: { "civil.surface": c.surface } });
    }

    const tc = civil.timeOfConcentration(ctx, { method: "kirpich", length: ft(310), slopeFtPerFt: 0.015, minInletTimeMin: 5, returnPeriodYr: 10 });
    const hgl = civil.hec22Hgl(ctx, {
      segments: [
        { from: "CI-1", to: "SMH-1", diameter: inch(15), flowCfs: 2.25, length: ft(87), invUpper: ft(96.8), invLower: ft(95.9), rimElev: ft(101.1) },
        { from: "SMH-1", to: "SMH-2", diameter: inch(18), flowCfs: 4.35, length: ft(81), invUpper: ft(95.7), invLower: ft(94.9), rimElev: ft(100.7) },
        { from: "SMH-2", to: "OF-1", diameter: inch(18), flowCfs: 5.10, length: ft(51), invUpper: ft(94.8), invLower: ft(94.25), rimElev: ft(100.0) },
      ],
    });
    const inlet = civil.inletCapacity(ctx, { placement: "on_grade", inletType: "combo", flowCfs: 2.25, longitudinalSlope: 0.015, crossSlope: 0.02, maxSpread: ft(8) });
    const designStorm = { durationMin: 24 * 60, returnPeriodYr: 10 };
    const storm = civil.designStorm(ctx, designStorm);
    const rainfallIn = storm.ok ? storm.run.values.find((v) => v.key === "total_depth_in")?.value : undefined;
    if (typeof rainfallIn !== "number") throw new Error("Design storm returned no rainfall depth.");
    const detention = civil.detentionRouting(ctx, {
      area: 1.5,
      storm: designStorm,
      curveNumber: 83,
      tcMin: 10,
      basin: {
        kind: "pond",
        stages: [
          { stage_ft: 94.0, area_ft2: 2800 },
          { stage_ft: 96.5, area_ft2: 5600 },
          { stage_ft: 98.5, area_ft2: 7800 },
        ],
      },
      outlets: [
        { kind: "orifice_circular", invert_ft: 94.0, diameter_ft: 0.67 },
        { kind: "weir_rectangular", crest_ft: 97.2, length_ft: 4.0 },
      ],
    });
    const stormHydraulics = civil.stormHydraulics(ctx, { returnPeriodYr: 10, useIdf: true });

    // 5. Site Utilities: 8" DIP Fire Main, 4" DIP Domestic Water, 8" PVC Sanitary Sewer + Appurtenances.
    const fireSys = { id: "sys-fire", kind: "civil.fire_water" as const, name: "8\" DIP Fire Main" };
    const waterSys = { id: "sys-water", kind: "civil.water" as const, name: "4\" DIP Domestic Water" };
    const sanSys = { id: "sys-san", kind: "civil.sanitary" as const, name: "Sanitary Sewer" };

    const fireRun = routes.along(ctx, {
      id: "fm",
      level: siteLevel,
      domain: "pipe",
      size: { shape: "pipe", nominalMm: 8 * 25.4, material: "steel", materialId: "civil.dip" },
      system: fireSys,
      height: ft(-5.0),
      points: [xy(26, 12), xy(26, 152), xy(80, 152)],
    });
    const fireHydrantBranch = routes.along(ctx, {
      id: "fhb",
      level: siteLevel,
      domain: "pipe",
      size: { shape: "pipe", nominalMm: 6 * 25.4, material: "steel", materialId: "civil.dip" },
      system: fireSys,
      height: ft(-5.0),
      points: [xy(26, 62), xy(68, 62)],
    });
    const waterRun = routes.along(ctx, {
      id: "wm",
      level: siteLevel,
      domain: "pipe",
      size: { shape: "pipe", nominalMm: 4 * 25.4, material: "steel", materialId: "civil.dip" },
      system: waterSys,
      height: ft(-4.8),
      points: [xy(176, 12), xy(176, 112)],
    });
    const sanRun = routes.along(ctx, {
      id: "san",
      level: siteLevel,
      domain: "pipe",
      size: { shape: "pipe", nominalMm: 8 * 25.4, material: "pvc", materialId: "civil.pvc_sdr26" },
      system: sanSys,
      height: ft(-7.8),
      slope: { rise: inch(0.15), per: ft(1) },
      flow: "with_points",
      points: [xy(162, 112), xy(162, 54), xy(106, 54), xy(106, 12)],
    });
    ctx.edit({ type: "set_element_class", elementIds: [fireRun.segment(1), fireRun.segment(2), fireHydrantBranch.segment(1)], classId: "civil.fire_water_pipe" });
    ctx.edit({ type: "set_element_class", elementIds: [waterRun.segment(1)], classId: "civil.water_pipe" });
    ctx.edit({ type: "set_element_class", elementIds: [sanRun.segment(1), sanRun.segment(2), sanRun.segment(3)], classId: "civil.sanitary_pipe" });

    // Utility Appurtenances.
    const hydrantType = makeSimplePart("Fire Hydrant", "Dry-Barrel 5-1/4\"", "pipe_accessory", { l: 2.0, w: 2.0, h: 3.0, cylinder: true });
    const valveType = makeSimplePart("Gate Valve & Box", "8\" Resilient Wedge", "pipe_accessory", { l: 1.5, w: 1.5, h: 1.0, cylinder: true });
    const pivType = makeSimplePart("Post Indicator Valve", "UL/FM PIV", "pipe_accessory", { l: 1.5, w: 1.5, h: 3.5, cylinder: true });
    const fdcType = makeSimplePart("Fire Dept. Connection", "Dual 2-1/2\" Storz", "pipe_accessory", { l: 1.5, w: 1.5, h: 3.0, cylinder: true });
    const wmvType = makeSimplePart("Water Meter Vault", "Precast 4'x6'", "pipe_accessory", { l: 6.0, w: 4.0, h: 1.0 });
    const sanMhType = makeSimplePart("Sanitary Manhole", "48\" Precast", "pipe_accessory", { l: 4.0, w: 4.0, h: 1.0, cylinder: true });
    const sanCoType = makeSimplePart("Sanitary Cleanout", "6\" Brass Plug", "pipe_accessory", { l: 1.5, w: 1.5, h: 0.5, cylinder: true });

    const utilParts: ReadonlyArray<{
      readonly id: string;
      readonly typeId: string;
      readonly def: ReturnType<typeof makeSimplePart>;
      readonly first?: boolean;
      readonly x: number;
      readonly y: number;
      readonly mark: string;
      readonly classId: string;
      readonly rimFt: number;
      readonly invFt: number;
    }> = [
      { id: "util-gv-1", typeId: "civil-gate-valve", def: valveType, first: true, x: 26, y: 18, mark: "GV-1", classId: "civil.gate_valve", rimFt: -2.2, invFt: -5.0 },
      { id: "util-piv-1", typeId: "civil-piv", def: pivType, first: true, x: 64, y: 152, mark: "PIV-1", classId: "civil.piv", rimFt: -1.6, invFt: -5.0 },
      { id: "util-fdc-1", typeId: "civil-fdc", def: fdcType, first: true, x: 82, y: 138, mark: "FDC-1", classId: "civil.fdc", rimFt: -0.4, invFt: -5.0 },
      { id: "util-fh-1", typeId: "civil-fire-hydrant", def: hydrantType, first: true, x: 68, y: 62, mark: "FH-1", classId: "civil.fire_hydrant", rimFt: -1.2, invFt: -5.0 },
      { id: "util-fh-2", typeId: "civil-fire-hydrant", def: hydrantType, x: 26, y: 188, mark: "FH-2", classId: "civil.fire_hydrant", rimFt: -2.4, invFt: -5.0 },
      { id: "util-wmv-1", typeId: "civil-wmv", def: wmvType, first: true, x: 176, y: 24, mark: "WMV-1", classId: "civil.water_meter_vault", rimFt: -0.7, invFt: -4.8 },
      { id: "util-sanco-1", typeId: "civil-san-co", def: sanCoType, first: true, x: 162, y: 110, mark: "SAN-CO-1", classId: "civil.sanitary_cleanout", rimFt: -0.3, invFt: -7.8 },
      { id: "util-sanmh-1", typeId: "civil-san-mh", def: sanMhType, first: true, x: 162, y: 54, mark: "SAN-MH-1", classId: "civil.sanitary_manhole", rimFt: -0.9, invFt: -8.5 },
      { id: "util-sanmh-2", typeId: "civil-san-mh", def: sanMhType, x: 106, y: 54, mark: "SAN-MH-2", classId: "civil.sanitary_manhole", rimFt: -1.1, invFt: -9.2 },
    ];
    for (const u of utilParts) {
      ctx.edit({
        type: "place_part",
        partId: u.id,
        typeId: u.typeId,
        ...(u.first ? { partType: u.def } : {}),
        levelId: siteLevel,
        discipline: "civil",
        position: ptMm(u.x, u.y),
        offsetMm: 0,
        rotationDeg: 0,
        mark: u.mark,
      });
      ctx.edit({ type: "set_element_class", elementIds: [u.id], classId: u.classId });
      ctx.edit({ type: "set_element_values", elementIds: [u.id], values: { "civil.rim_elevation": u.rimFt * FT_MM, "civil.invert_elevation": u.invFt * FT_MM } });
    }

    const fireFlow = civil.fireFlow(ctx, { areaFt2: 6_400, constructionType: "IIB", sprinklerReductionPct: 50 });
    const utilityDemand = civil.utilityDemand(ctx, {
      uses: [
        { label: "Commercial Flex Office", useType: "office", areaFt2: 3_600 },
        { label: "Service & Storage Bay", useType: "warehouse", areaFt2: 2_800 },
      ],
    });
    const fireHydraulics = civil.pressureHydraulics(ctx, {
      length: ft(195),
      diameter: inch(8),
      flowGpm: 1500,
      material: "civil.dip",
      inletPressurePsi: 68,
      fitting: "bend_90",
      testPressurePsi: 150,
    });
    const sanitaryHydraulics = civil.sanitaryHydraulics(ctx, {
      diameter: inch(8),
      slopePct: 1.25,
      peakFlowGpm: 42,
      material: "civil.pvc_sdr26",
      pipeRole: "main",
    });
    const siteUtilities = civil.siteUtilities(ctx, { surfaceId: proposedSurfaceId, waterCover: ft(3.5), sewerCover: ft(3.0), stormCover: ft(2.0) });

    // Site Furnishings: Dumpster Enclosure, ADA Curb Ramp & Safety Bollards.
    const dumpsterType = makeSimplePart("Dumpster Enclosure", "CMU 12'x12'", "generic", { l: 12, w: 12, h: 6 });
    const rampType = makeSimplePart("ADA Curb Ramp", "5' Tactile Warning", "generic", { l: 5, w: 6, h: 0.4 });
    const bollardType = makeSimplePart("Safety Bollard", "6\" Concrete-Filled Steel", "generic", { l: 0.7, w: 0.7, h: 3.5, cylinder: true });

    const furnishings: ReadonlyArray<{ readonly id: string; readonly typeId: string; readonly def: ReturnType<typeof makeSimplePart>; readonly first?: boolean; readonly x: number; readonly y: number; readonly mark: string; readonly classId: string }> = [
      { id: "site-de-1", typeId: "civil-dumpster-enclosure", def: dumpsterType, first: true, x: 220, y: 192, mark: "DE-1", classId: "civil.dumpster_enclosure" },
      { id: "site-cr-1", typeId: "civil-ada-curb-ramp", def: rampType, first: true, x: 135, y: 104, mark: "CR-1", classId: "civil.ada_curb_ramp" },
      { id: "site-bol-1", typeId: "civil-site-bollard", def: bollardType, first: true, x: 213, y: 185, mark: "BOL-1", classId: "civil.bollard" },
      { id: "site-bol-2", typeId: "civil-site-bollard", def: bollardType, x: 227, y: 185, mark: "BOL-2", classId: "civil.bollard" },
    ];
    for (const f of furnishings) {
      ctx.edit({
        type: "place_part",
        partId: f.id,
        typeId: f.typeId,
        ...(f.first ? { partType: f.def } : {}),
        levelId: siteLevel,
        discipline: "civil",
        position: ptMm(f.x, f.y),
        offsetMm: 0,
        rotationDeg: 0,
        mark: f.mark,
      });
      ctx.edit({ type: "set_element_class", elementIds: [f.id], classId: f.classId });
    }

    // 6. Phased Erosion & Sediment Control (Phase 1 Clearing/Grading & Phase 2 Final Stabilization).
    const lodId = civil.siteZone(ctx, {
      id: "esc-lod-1",
      name: "Limit of Disturbance (LOD)",
      purpose: "civil.esc_lod",
      level: siteLevel,
      stageId: "esc-stage-1",
      outline: rect(12, 14, 256, 232),
      values: {
        "civil.esc_measure_code": "LOD",
        "civil.soil_series": "Synthetic Silt Loam",
        "civil.soil_hsg": "B",
        "civil.soil_k_factor": 0.30,
        "civil.water_table_depth_ft": 6.5,
      },
    });
    const stockpileId = civil.siteZone(ctx, {
      id: "esc-stockpile-1",
      name: "Topsoil Stockpile (TS-SP)",
      purpose: "civil.esc_stockpile",
      level: siteLevel,
      stageId: "esc-stage-1",
      outline: rect(202, 202, 246, 226),
      values: { "civil.esc_measure_code": "TS-SP", "civil.stockpile_height_ft": 5.0 },
    });
    const tempSeedId = civil.siteZone(ctx, {
      id: "esc-ts-1",
      name: "Phase 1 Temporary Seeding",
      purpose: "civil.esc_seeding_zone",
      level: siteLevel,
      stageId: "esc-stage-1",
      outline: rect(16, 186, 194, 228),
      values: { "civil.esc_measure_code": "TS", "civil.seeding_type": "temporary_seeding" },
    });
    const permSeedId = civil.siteZone(ctx, {
      id: "esc-ps-1",
      name: "Phase 2 Permanent Seeding & Mulch",
      purpose: "civil.esc_seeding_zone",
      level: siteLevel,
      stageId: "esc-stage-2",
      outline: rect(14, 198, 252, 232),
      values: { "civil.esc_measure_code": "PS", "civil.seeding_type": "permanent_seeding" },
    });

    const sfFlId = civil.featureLine(ctx, {
      id: "fl-esc-sf",
      name: "Silt Fence (SF) — South & East Downslope",
      role: "silt_fence",
      stageId: "esc-stage-1",
      level: siteLevel,
      vertices: [
        { ...xy(12, 14), elevation: ft(-2.3) },
        { ...xy(110, 14), elevation: ft(-1.3) },
        { ...xy(146, 14), elevation: ft(-1.0) },
        { ...xy(256, 14), elevation: ft(0.0) },
        { ...xy(256, 232), elevation: ft(1.4) },
      ],
    });
    const ssfFlId = civil.featureLine(ctx, {
      id: "fl-esc-ssf",
      name: "Super Silt Fence (SSF) — West Outfall Perimeter",
      role: "super_silt_fence",
      stageId: "esc-stage-1",
      level: siteLevel,
      vertices: [
        { ...xy(12, 14), elevation: ft(-2.3) },
        { ...xy(12, 232), elevation: ft(-3.7) },
        { ...xy(98, 232), elevation: ft(-2.1) },
      ],
    });
    const ddFlId = civil.featureLine(ctx, {
      id: "fl-esc-dd",
      name: "Temporary Diversion Dike (DD) — North Upslope",
      role: "diversion_dike",
      stageId: "esc-stage-1",
      level: siteLevel,
      vertices: [
        { ...xy(108, 230), elevation: ft(-1.8) },
        { ...xy(252, 230), elevation: ft(1.4) },
      ],
    });

    const ceType = makeSimplePart("Stabilized Construction Entrance", "20'x50' VDOT #1 Stone", "generic", { l: 20, w: 50, h: 0.6 });
    const ipType = makeSimplePart("Inlet Sediment Protection", "Grate Filter Basket", "generic", { l: 4.5, w: 4.5, h: 1.5 });
    ctx.edit({ type: "place_part", partId: "esc-ce-1", typeId: "civil-esc-ce", partType: ceType, levelId: siteLevel, discipline: "civil", position: ptMm(127, 25), offsetMm: 0, rotationDeg: 0, mark: "CE-1" });
    ctx.edit({ type: "place_part", partId: "esc-ip-1", typeId: "civil-esc-ip", partType: ipType, levelId: siteLevel, discipline: "civil", position: ptMm(158, 72), offsetMm: 0, rotationDeg: 0, mark: "IP-1" });
    ctx.edit({ type: "place_part", partId: "esc-ip-2", typeId: "civil-esc-ip", levelId: siteLevel, discipline: "civil", position: ptMm(206, 94), offsetMm: 0, rotationDeg: 0, mark: "IP-2" });
    ctx.edit({ type: "place_part", partId: "esc-ip-3", typeId: "civil-esc-ip", levelId: siteLevel, discipline: "civil", position: ptMm(42, 150), offsetMm: 0, rotationDeg: 0, mark: "IP-3" });
    ctx.edit({ type: "set_element_class", elementIds: ["esc-ce-1"], classId: "civil.esc_construction_entrance" });
    ctx.edit({ type: "set_element_class", elementIds: ["esc-ip-1", "esc-ip-2", "esc-ip-3"], classId: "civil.esc_inlet_protection" });
    ctx.edit({ type: "set_construction_stage", elementIds: ["esc-ce-1", "esc-ip-1", "esc-ip-2", "esc-ip-3"], stageId: "esc-stage-1" });

    // Real kernel phase assignments so Phase 1, Phase 2, and New Construction filter live!
    ctx.edit({ type: "set_element_phases", ids: [ci1Id, ci2Id, ci3Id, smh1Id, smh2Id, of1Id], phaseCreated: "phase-esc-1" });
    ctx.edit({ type: "set_element_phases", ids: [stockpileId, tempSeedId, ddFlId], phaseCreated: "phase-esc-1", phaseDemolished: "phase-esc-2" });
    ctx.edit({ type: "set_element_phases", ids: [lodId, "esc-ce-1", "esc-ip-1", "esc-ip-2", "esc-ip-3", sfFlId, ssfFlId], phaseCreated: "phase-esc-1", phaseDemolished: "phase-new" });
    ctx.edit({ type: "set_element_phases", ids: [permSeedId], phaseCreated: "phase-esc-2", phaseDemolished: "phase-new" });

    const escTakeoff = civil.escTakeoff(ctx);

    // 7. Landscaping Beds & Plantings (Interior Parking Islands + Street & Perimeter Buffers).
    civil.siteZone(ctx, { id: "ls-island-sw", name: "South Parking Landscape Island W", purpose: "civil.landscape_bed", level: siteLevel, outline: rect(68, 36, 86, 74), values: { "civil.landscape_role": "interior_parking" } });
    civil.siteZone(ctx, { id: "ls-island-se", name: "South Parking Landscape Island E", purpose: "civil.landscape_bed", level: siteLevel, outline: rect(170, 36, 188, 74), values: { "civil.landscape_role": "interior_parking" } });
    civil.siteZone(ctx, { id: "ls-island-east", name: "East Bay Landscape Island", purpose: "civil.landscape_bed", level: siteLevel, outline: rect(188, 120, 202, 168), values: { "civil.landscape_role": "interior_parking" } });
    civil.siteZone(ctx, { id: "ls-buffer-south", name: "South Street Frontage Buffer", purpose: "civil.landscape_bed", level: siteLevel, outline: rect(12, 16, 110, 32), values: { "civil.landscape_role": "street_buffer" } });
    civil.siteZone(ctx, { id: "ls-buffer-north", name: "North Perimeter Landscape Buffer", purpose: "civil.landscape_bed", level: siteLevel, outline: rect(96, 204, 250, 224), values: { "civil.landscape_role": "street_buffer" } });

    const decTreeType = makeSimplePart("Deciduous Shade Tree", "2.5\" Cal. B&B", "generic", { l: 16, w: 16, h: 18, cylinder: true });
    const evTreeType = makeSimplePart("Evergreen Screening Tree", "8' Ht. B&B", "generic", { l: 10, w: 10, h: 12, cylinder: true });
    const shrubType = makeSimplePart("Evergreen Shrub Mass", "#3 Container", "generic", { l: 4, w: 4, h: 3, cylinder: true });

    // Clean representative groupings (6 schedule entries, 29 trees + 22 shrubs -> passes interior & peripheral ratios!).
    const plantings: ReadonlyArray<{
      readonly id: string;
      readonly kind: "dec" | "ev" | "sh";
      readonly x: number;
      readonly y: number;
      readonly mark: string;
      readonly bot: string;
      readonly com: string;
      readonly cat: string;
      readonly cal: number;
      readonly ht: number;
      readonly spr: number;
      readonly qty: number;
      readonly cont: string;
      readonly role: string;
    }> = [
      { id: "pl-ar-1", kind: "dec", x: 77, y: 55, mark: "AR-1", bot: "Acer rubrum", com: "Red Maple", cat: "shade_tree", cal: 2.5, ht: 12, spr: 20, qty: 2, cont: "B&B", role: "interior_parking" },
      { id: "pl-ar-2", kind: "dec", x: 179, y: 55, mark: "AR-2", bot: "Acer rubrum", com: "Red Maple", cat: "shade_tree", cal: 2.5, ht: 12, spr: 20, qty: 2, cont: "B&B", role: "interior_parking" },
      { id: "pl-qr-s", kind: "dec", x: 56, y: 24, mark: "QR-S", bot: "Quercus rubra", com: "Northern Red Oak", cat: "shade_tree", cal: 2.5, ht: 12, spr: 24, qty: 8, cont: "B&B", role: "street_buffer" },
      { id: "pl-qr-n", kind: "dec", x: 172, y: 214, mark: "QR-N", bot: "Quercus rubra", com: "Northern Red Oak", cat: "shade_tree", cal: 2.5, ht: 12, spr: 24, qty: 8, cont: "B&B", role: "street_buffer" },
      { id: "pl-to-n", kind: "ev", x: 224, y: 214, mark: "TO-N", bot: "Thuja standishii x plicata", com: "Green Giant Arborvitae", cat: "evergreen_tree", cal: 2.0, ht: 8, spr: 10, qty: 9, cont: "B&B", role: "street_buffer" },
      { id: "pl-ig-f", kind: "sh", x: 135, y: 112, mark: "IG-F", bot: "Ilex glabra", com: "Inkberry Holly", cat: "shrub", cal: 0, ht: 2.5, spr: 3, qty: 22, cont: "#3 Cont.", role: "foundation" },
    ];
    let firstDec = true;
    let firstEv = true;
    let firstSh = true;
    for (const pl of plantings) {
      const typeId = pl.kind === "dec" ? "civil-tree-deciduous" : pl.kind === "ev" ? "civil-tree-evergreen" : "civil-shrub-mass";
      const def = pl.kind === "dec" ? decTreeType : pl.kind === "ev" ? evTreeType : shrubType;
      const includeDef = pl.kind === "dec" ? firstDec : pl.kind === "ev" ? firstEv : firstSh;
      if (pl.kind === "dec") firstDec = false;
      else if (pl.kind === "ev") firstEv = false;
      else firstSh = false;
      ctx.edit({
        type: "place_part",
        partId: pl.id,
        typeId,
        ...(includeDef ? { partType: def } : {}),
        levelId: siteLevel,
        discipline: "civil",
        position: ptMm(pl.x, pl.y),
        offsetMm: 0,
        rotationDeg: 0,
        mark: pl.mark,
      });
    }
    ctx.edit({ type: "set_element_class", elementIds: plantings.map((p) => p.id), classId: "civil.plant" });
    for (const pl of plantings) {
      ctx.edit({
        type: "set_element_values",
        elementIds: [pl.id],
        values: {
          "civil.botanical_name": pl.bot,
          "civil.common_name": pl.com,
          "civil.plant_category": pl.cat,
          ...(pl.cal > 0 ? { "civil.plant_caliper_in": pl.cal } : {}),
          "civil.plant_height_ft": pl.ht,
          "civil.plant_spread_ft": pl.spr,
          "civil.plant_quantity": pl.qty,
          "civil.plant_container": pl.cont,
          "civil.landscape_role": pl.role,
        },
      });
    }
    const landscape = civil.landscapeCompliance(ctx);

    // 8. Exterior Full-Cutoff LED Site Lighting Poles & Entry Bollards (BUG U0 Dark-Sky Compliant).
    const poleType = makeSimplePart("Exterior Site Light Pole", "18' Full-Cutoff Type V LED", "lighting_fixture", { l: 1.5, w: 1.5, h: 18, cylinder: true });
    const lightBollardType = makeSimplePart("Exterior Lighted Bollard", "42\" Full-Cutoff LED", "lighting_fixture", { l: 0.8, w: 0.8, h: 3.5, cylinder: true });
    const luminaires: ReadonlyArray<{ readonly id: string; readonly pole: boolean; readonly x: number; readonly y: number; readonly rot: number; readonly mark: string; readonly profile: string }> = [
      { id: "ext-lp-1", pole: true, x: 77, y: 66, rot: 270, mark: "LP-1", profile: "site_area_pole_type5_led" },
      { id: "ext-lp-2", pole: true, x: 135, y: 66, rot: 270, mark: "LP-2", profile: "site_area_pole_type5_led" },
      { id: "ext-lp-3", pole: true, x: 179, y: 66, rot: 270, mark: "LP-3", profile: "site_area_pole_type5_led" },
      { id: "ext-lp-4", pole: true, x: 66, y: 146, rot: 180, mark: "LP-4", profile: "site_area_pole_type5_led" },
      { id: "ext-lp-5", pole: true, x: 196, y: 146, rot: 0, mark: "LP-5", profile: "site_area_pole_type5_led" },
      { id: "ext-lp-6", pole: true, x: 135, y: 192, rot: 90, mark: "LP-6", profile: "site_area_pole_type5_led" },
      { id: "ext-bl-1", pole: false, x: 118, y: 108, rot: 0, mark: "BL-1", profile: "exterior_wall_pack_led" },
      { id: "ext-bl-2", pole: false, x: 152, y: 108, rot: 0, mark: "BL-2", profile: "exterior_wall_pack_led" },
    ];
    let firstPole = true;
    let firstBol = true;
    for (const lum of luminaires) {
      const includeDef = lum.pole ? firstPole : firstBol;
      if (lum.pole) firstPole = false;
      else firstBol = false;
      ctx.edit({
        type: "place_part",
        partId: lum.id,
        typeId: lum.pole ? "elec-site-pole-18ft-led" : "elec-site-bollard-led",
        ...(includeDef ? { partType: lum.pole ? poleType : lightBollardType } : {}),
        levelId: siteLevel,
        discipline: "electrical",
        position: ptMm(lum.x, lum.y),
        offsetMm: 0,
        rotationDeg: lum.rot,
        mark: lum.mark,
      });
      electrical.setLuminaireIes(ctx, lum.id, { profile: lum.profile });
    }
    const sitePhotometrics = electrical.runExteriorPhotometrics(ctx, { gridSpacing: ft(12), maxPropertyLineFc: 0.5 });

    // Live Site Statistics calculation.
    const siteStats = civil.siteStatistics(ctx, { parcelId });

    // 3D Site Overview for interactive browser inspection.
    ctx.edit({
      type: "create_3d_view",
      viewId: "view-3d-civil-site",
      name: "3D Site Overview — Sample Commerce Park",
      projection: "perspective",
      showCropBox: false,
      camera: { eye: { x: -24_000, y: -32_000, z: 36_000 }, target: { x: 41_000, y: 37_000, z: 1_500 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 55, orthoHeightMm: 45_000 },
    });

    // =========================================================================
    // 9. CREATE ALL 11 ARCH D SHEETS (C-001 through C-401)
    // =========================================================================
    const sheetSpec = (id: string, number: string, name: string, sortOrder: number) =>
      documents.sheet(ctx, { id, number, name, discipline: "civil", group: "Civil", titleBlock: "arch_d_mutinybim", sortOrder });

    const c001 = sheetSpec("sheet-c001", "C-001", "COVER SHEET & LIVE SITE STATISTICS", 10);
    const c002 = sheetSpec("sheet-c002", "C-002", "GENERAL NOTES, LEGEND & SITE DETAILS", 20);
    const c101 = sheetSpec("sheet-c101", "C-101", "EXISTING CONDITIONS PLAN", 30);
    const c102 = sheetSpec("sheet-c102", "C-102", "SITE LAYOUT & HORIZONTAL CONTROL PLAN", 40);
    const c103 = sheetSpec("sheet-c103", "C-103", "UTILITY PLAN (WATER, FIRE, SANITARY & STORM)", 50);
    const c104 = sheetSpec("sheet-c104", "C-104", "GRADING PLAN & EARTHWORK SUMMARY", 60);
    const c201 = sheetSpec("sheet-c201", "C-201", "EROSION & SEDIMENT CONTROL — PHASE 1", 70);
    const c202 = sheetSpec("sheet-c202", "C-202", "EROSION & SEDIMENT CONTROL — PHASE 2 & DETAILS", 80);
    const c301 = sheetSpec("sheet-c301", "C-301", "UTILITY & STORM SEWER PROFILES", 90);
    const c302 = sheetSpec("sheet-c302", "C-302", "STORM DRAINAGE PLAN, CAPACITY & HGL", 100);
    const c401 = sheetSpec("sheet-c401", "C-401", "LANDSCAPING, PHOTOMETRICS, EASEMENTS & SWEPT PATH", 110);

    const siteCrop = { min: ptMm(-12, -12), max: ptMm(282, 254) };

    const hideAllStorm = {
      "service:civil.storm": { visible: false },
      "civil.storm_pipe": { visible: false },
      "civil.storm_inlet": { visible: false },
      "civil.manhole": { visible: false },
      "civil.outfall": { visible: false },
    };
    const hideAllUtilities = {
      "service:civil.water": { visible: false },
      "service:civil.fire_water": { visible: false },
      "service:civil.sanitary": { visible: false },
      "civil.water_pipe": { visible: false },
      "civil.fire_water_pipe": { visible: false },
      "civil.sanitary_pipe": { visible: false },
      "civil.fire_hydrant": { visible: false },
      "civil.gate_valve": { visible: false },
      "civil.piv": { visible: false },
      "civil.fdc": { visible: false },
      "civil.water_meter_vault": { visible: false },
      "civil.sanitary_manhole": { visible: false },
      "civil.sanitary_cleanout": { visible: false },
    };
    const hideEscAndPlants = {
      "civil.esc_construction_entrance": { visible: false },
      "civil.esc_inlet_protection": { visible: false },
      "civil.plant": { visible: false },
      lighting_fixtures: { visible: false },
    };

    // -------------------------------------------------------------------------
    // SHEET C-001: COVER SHEET & LIVE SITE STATISTICS
    // -------------------------------------------------------------------------
    const ewVal = (key: string) => {
      const v = earthwork.ok ? earthwork.run.values.find((r) => r.key === key)?.value : undefined;
      return typeof v === "number" ? v : 0;
    };
    const ffVal = (key: string) => {
      const v = fireFlow.ok ? fireFlow.run.values.find((r) => r.key === key)?.value : undefined;
      return typeof v === "number" ? v : 0;
    };
    const udVal = (key: string) => {
      const v = utilityDemand.ok ? utilityDemand.run.values.find((r) => r.key === key)?.value : undefined;
      return typeof v === "number" ? v : 0;
    };
    const sheetIndexView = documents.schedule(ctx, {
      id: "view-sched-sheet-index",
      category: "sheet_list",
      name: "DRAWING SHEET INDEX",
      columns: [
        { field: "number", heading: "SHEET NO." },
        { field: "name", heading: "SHEET TITLE" },
      ],
      showAutoCount: false,
    });
    const siteStatsView = documents.formSchedule(ctx, {
      id: "view-sched-site-stats",
      kind: "civil_site_statistics",
      name: "SITE STATISTICS & ZONING COMPLIANCE",
    });
    const parkingBayView = documents.schedule(ctx, {
      id: "view-sched-parking-cover",
      template: "civil:schedule_template:site_parking_bay_schedule",
      name: "PARKING BAY SUMMARY SCHEDULE",
    });

    ctx.edit({
      type: "create_text_note",
      itemId: "note-c001-cover",
      ownerId: c001,
      at: { x: 32, y: 28 },
      width: 350,
      textSize: 3.0,
      paragraphs: [
        { runs: [{ text: "SAMPLE COMMERCE PARK — COMMERCIAL SITE PLAN SET", bold: true }] },
        { runs: [{ text: "SYNTHETIC COMMERCIAL PAD-SITE SHOWCASE  |  LOT 1 (1.500 ACRES, C-2 FLEX)" }] },
        { runs: [{ text: "CRS / DATUM: NAD83 / State Plane North (EPSG:2283, ftUS, GF 0.99995)  |  NAVD88 (BM-1 EL = 100.00', FFE = 102.00')" }] },
        { runs: [{ text: `ISO FIRE FLOW (6,400 SF TYPE IIB, 50% SPRINKLERED): ${Math.round(ffVal("required_fire_flow_gpm"))} GPM FOR ${ffVal("duration_hr") || 2} HR` }] },
        { runs: [{ text: `WATER / SANITARY DEMAND: ${Math.round(udVal("water_avg_gpd"))} GPD AVG WATER  |  ${Math.round(udVal("sanitary_avg_gpd"))} GPD AVG SANITARY` }] },
        { runs: [{ text: `EARTHWORK (6\" TOPSOIL STRIP, 0.85 SHRINK / 1.15 SWELL): ADJ. CUT ${ewVal("adjusted_cut_yd3").toFixed(1)} CY  |  ADJ. FILL ${ewVal("adjusted_fill_yd3").toFixed(1)} CY` }] },
        { runs: [{ text: "NOTE: 100% SYNTHETIC DEMONSTRATION MODEL FOR MULTI-SHEET CIVIL REVIEW." }] },
      ],
    });
    placeTopLeft(ctx, c001, sheetIndexView, 32, 132, "with_line");
    const c001StatsBox = placeTopLeft(ctx, c001, siteStatsView, 415, 28, "with_line");
    const c001ParkBox = placeTopLeft(ctx, c001, parkingBayView, 415, Math.max(c001StatsBox.bottomMm + 22, 230), "with_line");
    civil.placeNarrativeBlock(ctx, c001, { x: mm(415), y: mm(Math.max(c001ParkBox.bottomMm + 22, 365)) }, "civil_certification_block", {
      id: "tbl-c001-cert",
      projectName: "Sample Commerce Park — Lot 1",
      preparedBy: "Synthetic Civil Engineering",
    });

    // -------------------------------------------------------------------------
    // SHEET C-002: GENERAL NOTES, LEGEND & SITE DETAILS (#4694 Library at exact defaultScale)
    // -------------------------------------------------------------------------
    civil.placeNarrativeBlock(ctx, c002, { x: mm(24), y: mm(22) }, "civil_general_notes", {
      id: "spec-c002-general",
      width: mm(318),
      columns: 2,
      maxHeight: mm(265),
      projectName: "Sample Commerce Park",
    });
    civil.placeNarrativeBlock(ctx, c002, { x: mm(24), y: mm(302) }, "civil_utility_notes", {
      id: "spec-c002-utility",
      width: mm(318),
      columns: 2,
      maxHeight: mm(265),
      projectName: "Sample Commerce Park",
    });

    // 6 parametric vector Civil Standard Details on right half of C-002 at exact defaultScale (0 tight/overhang).
    const dtlX0 = 356;
    const dtlGapX = 14;
    const dtlGapY = 26;
    const dPave = civil.placeStandardDetail(ctx, c002, { x: mm(dtlX0), y: mm(22) }, "builtin:detail_assembly:civil_pavement_section");
    const dCurb = civil.placeStandardDetail(ctx, c002, { x: mm(dtlX0 + dPave.paperWidthMm + dtlGapX), y: mm(22) }, "builtin:detail_assembly:civil_curb_and_gutter");
    const row2Y = 22 + Math.max(dPave.paperHeightMm, dCurb.paperHeightMm) + dtlGapY;
    const dWalk = civil.placeStandardDetail(ctx, c002, { x: mm(dtlX0), y: mm(row2Y) }, "builtin:detail_assembly:civil_sidewalk_section");
    const dTrench = civil.placeStandardDetail(ctx, c002, { x: mm(dtlX0 + dWalk.paperWidthMm + dtlGapX), y: mm(row2Y) }, "builtin:detail_assembly:civil_utility_trench_bedding", { parameters: { pipeDiameterMm: inch(15), coverDepthMm: ft(4) } });
    const row3Y = row2Y + Math.max(dWalk.paperHeightMm, dTrench.paperHeightMm) + dtlGapY;
    const dHyd = civil.placeStandardDetail(ctx, c002, { x: mm(dtlX0), y: mm(row3Y) }, "builtin:detail_assembly:civil_hydrant_valve_box");
    civil.placeStandardDetail(ctx, c002, { x: mm(dtlX0 + dHyd.paperWidthMm + dtlGapX), y: mm(row3Y) }, "builtin:detail_assembly:civil_sanitary_cleanout");

    // -------------------------------------------------------------------------
    // SHEET C-101: EXISTING CONDITIONS PLAN
    // -------------------------------------------------------------------------
    ctx.edit({
      type: "create_view",
      viewId: "view-c101-existing",
      name: "Existing Conditions Plan (1\" = 25')",
      viewType: "floor_plan",
      crop: siteCrop,
      props: {
        level: "Level 1",
        discipline: "civil",
        scale: 300,
        visualStyle: "wireframe",
        phaseId: "phase-existing",
        phaseFilterId: "pf-all",
        viewBottomMm: Math.round(-12 * FT_MM),
        viewDepthMm: 0,
        hiddenElementIds: [proposedSurfaceId, bldgSlabId],
        categoryOverrides: { ...hideEscAndPlants, ...hideAllStorm, ...hideAllUtilities, tags: { visible: false } },
        civilSite: { mode: "grading", maskBuildingInterior: false, showLegend: true, elevations: "datum" },
      },
    });
    const surfSchedC101 = documents.schedule(ctx, {
      id: "view-sched-surfaces-c101",
      template: "civil:schedule_template:grading_surface_schedule",
      name: "SURVEY & GRADING SURFACE SCHEDULE",
    });
    const c101PlanBox = placeTopLeft(ctx, c101, "view-c101-existing", 32, 32, "with_line");
    const c101SchedBox = placeTopLeft(ctx, c101, surfSchedC101, Math.max(c101PlanBox.rightMm + 24, 385), 32, "with_line");
    ctx.edit({
      type: "create_text_note",
      itemId: "note-c101-survey",
      ownerId: c101,
      at: { x: Math.max(c101PlanBox.rightMm + 24, 385), y: Math.max(c101SchedBox.bottomMm + 24, 195) },
      width: 380,
      textSize: 2.6,
      paragraphs: [
        { runs: [{ text: "EXISTING CONDITIONS & TOPOGRAPHIC SURVEY NOTES", bold: true }] },
        { runs: [{ text: "1. PARCEL: LOT 1, SAMPLE COMMERCE PARK — 270.00' x 242.00' (65,340 SF / 1.500 ACRES)." }] },
        { runs: [{ text: "2. HORIZONTAL DATUM: NAD83 / State Plane North (EPSG:2283, ftUS, Grid Factor 0.99995)." }] },
        { runs: [{ text: "3. VERTICAL DATUM: NAVD88. BENCHMARK BM-1 (SYNTHETIC BRASS DISK) EL = 100.00'." }] },
        { runs: [{ text: "4. EXISTING TOPOGRAPHY: LANDXML 1.2 TIN SLOPING NE (103.8') TO NW/SW (98.2')." }] },
        { runs: [{ text: "5. SOILS: SYNTHETIC SILT LOAM (HSG B, K = 0.30, SEASONAL WATER TABLE DEPTH 6.5 FT)." }] },
        { runs: [{ text: "6. EXISTING PUBLIC UTILITIES LOCATED WITHIN 15' SOUTH PUBLIC UTILITY EASEMENT." }] },
      ],
    });

    // -------------------------------------------------------------------------
    // SHEET C-102: SITE LAYOUT & HORIZONTAL CONTROL PLAN
    // -------------------------------------------------------------------------
    ctx.edit({
      type: "create_view",
      viewId: "view-c102-layout",
      name: "Site Layout & Horizontal Control Plan (1\" = 25')",
      viewType: "floor_plan",
      crop: siteCrop,
      props: {
        level: "Level 1",
        discipline: "civil",
        scale: 300,
        visualStyle: "wireframe",
        phaseId: "phase-new",
        phaseFilterId: "pf-complete",
        viewBottomMm: Math.round(-6 * FT_MM),
        viewDepthMm: 0,
        categoryOverrides: {
          ...hideEscAndPlants,
          ...hideAllStorm,
          ...hideAllUtilities,
          "civil.grading_surface": { visible: false },
          tags: { visible: false },
          "civil.parcel": { colour: "#9a3412" },
          "civil.setback": { colour: "#15803d", lineWeights: { projection: "wide" } },
        },
        civilSite: {
          mode: "site_plan",
          maskBuildingInterior: true,
          showParkingStriping: true,
          showMetesAndBounds: true,
          showSweptPath: true,
          showLegend: true,
          zoneStyles: { "easm-fire-west": { colour: "#b45309", weight: "wide" } },
        },
      },
    });
    const easementSched = documents.schedule(ctx, {
      id: "view-sched-easements-c102",
      template: "civil:schedule_template:site_easement_schedule",
      name: "SITE EASEMENT SCHEDULE",
    });
    const c102PlanBox = placeTopLeft(ctx, c102, "view-c102-layout", 32, 32, "with_line");
    const c102RightX = Math.max(c102PlanBox.rightMm + 22, 385);
    const c102EasBox = placeTopLeft(ctx, c102, easementSched, c102RightX, 32, "with_line");
    const c102DtlY = Math.max(c102EasBox.bottomMm + 24, 175);
    const dDump = civil.placeStandardDetail(ctx, c102, { x: mm(c102RightX), y: mm(c102DtlY) }, "builtin:detail_assembly:civil_dumpster_pad");
    const c102LowY = Math.max(c102PlanBox.bottomMm + 22, 370);
    const dBol = civil.placeStandardDetail(ctx, c102, { x: mm(32), y: mm(c102LowY) }, "builtin:detail_assembly:civil_bollard");
    civil.placeStandardDetail(ctx, c102, { x: mm(32 + dBol.paperWidthMm + 18), y: mm(c102LowY) }, "builtin:detail_assembly:civil_ada_sign");
    ctx.edit({
      type: "create_text_note",
      itemId: "note-c102-control",
      ownerId: c102,
      at: { x: c102RightX + dDump.paperWidthMm + 16, y: c102DtlY },
      width: 225,
      textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "HORIZONTAL CONTROL NOTES", bold: true }] },
        { runs: [{ text: "1. BUILDING: 100'x64' FLEX PAD (6,400 SF), SET BACK >= 25' FRONT, 15' SIDE, 20' REAR." }] },
        { runs: [{ text: "2. PARKING: 28 STALLS (26 STD 9'x18' + 2 ADA INCL. 1 VAN-ACCESSIBLE + 1 LOADING)." }] },
        { runs: [{ text: "3. FIRE ACCESS: 24' WEST FIRE LANE VERIFIED FOR 40' FIRE APPARATUS SWEPT PATH." }] },
        { runs: [{ text: "4. ENCLOSURE: CMU DUMPSTER PAD DE-1 WITH CONCRETE-FILLED BOLLARDS BOL-1/BOL-2." }] },
        { runs: [{ text: "5. SEE C-002 FOR PAVEMENT, CURB, SIDEWALK & UTILITY DETAILS." }] },
      ],
    });

    // -------------------------------------------------------------------------
    // SHEET C-103: UTILITY PLAN (WATER, FIRE, SANITARY, STORM & CROSSINGS)
    // -------------------------------------------------------------------------
    ctx.edit({
      type: "create_view",
      viewId: "view-c103-utilities",
      name: "Site Utility Plan — Water, Fire, Sanitary & Storm (1\" = 25')",
      viewType: "floor_plan",
      crop: siteCrop,
      props: {
        level: "Level 1",
        discipline: "civil",
        scale: 300,
        visualStyle: "wireframe",
        phaseId: "phase-new",
        phaseFilterId: "pf-complete",
        viewBottomMm: Math.round(-12 * FT_MM),
        viewDepthMm: 0,
        categoryOverrides: {
          ...hideEscAndPlants,
          "civil.grading_surface": { visible: false },
          "civil.dumpster_enclosure": { visible: false },
          "civil.bollard": { visible: false },
          "civil.ada_curb_ramp": { visible: false },
        },
        civilSite: { mode: "utilities", maskBuildingInterior: true, showLegend: true },
      },
    });
    const utilPipeSched = documents.schedule(ctx, {
      id: "view-sched-util-pipes",
      template: "civil:schedule_template:site_utility_pipe_schedule",
      name: "SITE UTILITY PIPE SCHEDULE",
    });
    const utilStructSched = documents.schedule(ctx, {
      id: "view-sched-util-structs",
      template: "civil:schedule_template:site_utility_structure_schedule",
      name: "SITE UTILITY APPURTENANCE SCHEDULE",
    });
    const c103PlanBox = placeTopLeft(ctx, c103, "view-c103-utilities", 32, 32, "with_line");
    const c103RightX = Math.max(c103PlanBox.rightMm + 22, 385);
    const c103PipeBox = placeTopLeft(ctx, c103, utilPipeSched, c103RightX, 32, "with_line");
    placeTopLeft(ctx, c103, utilStructSched, c103RightX, Math.max(c103PipeBox.bottomMm + 20, 200), "with_line");
    const fhVel = fireHydraulics.ok ? (fireHydraulics.run.values.find((v) => v.key === "velocity_fps")?.value ?? 0) : 0;
    const fhRes = fireHydraulics.ok ? (fireHydraulics.run.values.find((v) => v.key === "residual_pressure_psi")?.value ?? 0) : 0;
    const sanVel = sanitaryHydraulics.ok ? (sanitaryHydraulics.run.values.find((v) => v.key === "full_velocity_fps")?.value ?? 0) : 0;
    ctx.edit({
      type: "create_text_note",
      itemId: "note-c103-util",
      ownerId: c103,
      at: { x: 32, y: Math.max(c103PlanBox.bottomMm + 18, 370) },
      width: 345,
      textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "UTILITY HYDRAULICS & CROSSING SUMMARY", bold: true }] },
        { runs: [{ text: `FIRE MAIN (8\" DIP CL 52, 1500 GPM): V = ${Number(fhVel).toFixed(1)} FPS, RESIDUAL = ${Number(fhRes).toFixed(1)} PSI.` }] },
        { runs: [{ text: `SANITARY SEWER (8\" PVC SDR-26 @ 1.25%): Vfull = ${Number(sanVel).toFixed(1)} FPS (>= 2.0 FPS).` }] },
        { runs: [{ text: "SEPARATION: WATER/FIRE MAINS >= 10' HORIZ & >= 18\" VERT OVER SEWER/STORM." }] },
        { runs: [{ text: "FROST COVER: >= 3.5' WATER/FIRE, >= 3.0' SANITARY, >= 2.0' STORM." }] },
      ],
    });

    // -------------------------------------------------------------------------
    // SHEET C-104: GRADING PLAN (EG/FG CONTOURS, SPOT ELEVATIONS, SLOPE ARROWS, EARTHWORK)
    // -------------------------------------------------------------------------
    ctx.edit({
      type: "create_view",
      viewId: "view-c104-grading",
      name: "Grading & Drainage Plan — NAVD88 Datum (1\" = 25')",
      viewType: "floor_plan",
      crop: siteCrop,
      props: {
        level: "Level 1",
        discipline: "civil",
        scale: 300,
        visualStyle: "wireframe",
        phaseId: "phase-new",
        phaseFilterId: "pf-complete",
        viewBottomMm: Math.round(-12 * FT_MM),
        viewDepthMm: 0,
        categoryOverrides: {
          ...hideEscAndPlants,
          ...hideAllStorm,
          ...hideAllUtilities,
          tags: { visible: false },
        },
        civilSite: {
          mode: "grading",
          maskBuildingInterior: true,
          showLegend: true,
          elevations: "datum",
          finishedFloorSlabId: bldgSlabId,
        },
      },
    });
    // Slope arrows on C-104 Grading Plan.
    const slopeArrows: ReadonlyArray<{ readonly id: string; readonly from: [number, number]; readonly to: [number, number]; readonly label: string }> = [
      { id: "arrow-slope-ada", from: [135, 112], to: [135, 86], label: "1.6%" },
      { id: "arrow-slope-west", from: [82, 148], to: [56, 148], label: "2.1%" },
      { id: "arrow-slope-swale", from: [195, 210], to: [90, 215], label: "1.4%" },
      { id: "arrow-slope-lot", from: [204, 60], to: [164, 68], label: "1.2%" },
    ];
    for (const sa of slopeArrows) {
      ctx.edit({ type: "add_drawing_item", itemId: sa.id, ownerId: "view-c104-grading", shape: "line", points: [ptMm(sa.from[0], sa.from[1]), ptMm(sa.to[0], sa.to[1])], lineStyle: { weight: "medium" } });
      ctx.edit({ type: "add_drawing_item", itemId: `${sa.id}-lbl`, ownerId: "view-c104-grading", shape: "text", points: [ptMm((sa.from[0] + sa.to[0]) / 2, (sa.from[1] + sa.to[1]) / 2 + 4)], text: sa.label, textSize: 2.0 });
    }
    const surfSchedC104 = documents.schedule(ctx, {
      id: "view-sched-surfaces-c104",
      template: "civil:schedule_template:grading_surface_schedule",
      name: "GRADING SURFACE SCHEDULE",
    });
    const c104PlanBox = placeTopLeft(ctx, c104, "view-c104-grading", 32, 32, "with_line");
    const c104RightX = Math.max(c104PlanBox.rightMm + 22, 385);
    const c104SurfBox = placeTopLeft(ctx, c104, surfSchedC104, c104RightX, 32, "with_line");
    ctx.edit({
      type: "create_text_note",
      itemId: "note-c104-earthwork",
      ownerId: c104,
      at: { x: c104RightX, y: Math.max(c104SurfBox.bottomMm + 24, 185) },
      width: 390,
      textSize: 2.6,
      paragraphs: [
        { runs: [{ text: "EARTHWORK CUT & FILL BALANCE (LANDXML 1.2 PRISMOIDAL TIN)", bold: true }] },
        { runs: [{ text: `PROPOSED PAD FFE: ${(PROJECT_BASE_ELEV_FT + (padCenter ? padCenter.elevationMm / FT_MM : 0)).toFixed(2)}' NAVD88` }] },
        { runs: [{ text: `RAW CUT: ${ewVal("raw_cut_yd3").toFixed(1)} CY   |   RAW FILL: ${ewVal("raw_fill_yd3").toFixed(1)} CY   |   RAW NET: ${ewVal("raw_net_yd3").toFixed(1)} CY` }] },
        { runs: [{ text: `TOPSOIL STRIP (6\"): ${ewVal("topsoil_strip_yd3").toFixed(1)} CY   |   FACTORS: 0.85 SHRINK / 1.15 SWELL` }] },
        { runs: [{ text: `ADJUSTED CUT: ${ewVal("adjusted_cut_yd3").toFixed(1)} CY   |   ADJUSTED FILL: ${ewVal("adjusted_fill_yd3").toFixed(1)} CY   |   ADJUSTED NET: ${ewVal("adjusted_net_yd3").toFixed(1)} CY` }] },
        { runs: [{ text: "ADA ACCESSIBLE ROUTE: MAX 2.0% CROSS SLOPE, MAX 5.0% RUNNING SLOPE (DESIGNED AT 1.5%–1.8%)." }] },
        { runs: [{ text: "POSITIVE DRAINAGE: MIN 1.0% PAVED, MIN 2.0% TURF AWAY FROM BUILDING PERIMETER." }] },
      ],
    });

    // -------------------------------------------------------------------------
    // SHEET C-201: EROSION & SEDIMENT CONTROL — PHASE 1 + TAKEOFF & SEQUENCE
    // -------------------------------------------------------------------------
    ctx.edit({
      type: "create_view",
      viewId: "view-c201-esc-p1",
      name: "E&SC Plan — Phase 1 Clearing & Grading (1\" = 25')",
      viewType: "floor_plan",
      crop: siteCrop,
      props: {
        level: "Level 1",
        discipline: "civil",
        scale: 300,
        visualStyle: "wireframe",
        phaseId: "phase-esc-1",
        phaseFilterId: "pf-all",
        viewBottomMm: Math.round(-6 * FT_MM),
        viewDepthMm: 0,
        categoryOverrides: {
          ...hideAllUtilities,
          "service:civil.storm": { visible: false },
          "civil.plant": { visible: false },
          lighting_fixtures: { visible: false },
          "civil.dumpster_enclosure": { visible: false },
          "civil.bollard": { visible: false },
          "civil.ada_curb_ramp": { visible: false },
          tags: { visible: false },
        },
        civilSite: { mode: "esc", maskBuildingInterior: true, escStageId: "esc-stage-1", showLegend: true },
      },
    });
    const escTakeoffView = documents.formSchedule(ctx, {
      id: "view-sched-esc-takeoff",
      kind: "civil_esc_takeoff",
      name: "PHASED E&SC QUANTITY TAKEOFF",
    });
    const c201PlanBox = placeTopLeft(ctx, c201, "view-c201-esc-p1", 32, 32, "with_line");
    const c201RightX = Math.max(c201PlanBox.rightMm + 22, 385);
    const c201TakeoffBox = placeTopLeft(ctx, c201, escTakeoffView, c201RightX, 32, "with_line");
    civil.placeNarrativeBlock(ctx, c201, { x: mm(c201RightX), y: mm(Math.max(c201TakeoffBox.bottomMm + 22, 245)) }, "civil_esc_sequence", {
      id: "spec-c201-esc-seq",
      width: mm(410),
      columns: 3,
      maxHeight: mm(310),
      projectName: "Sample Commerce Park",
    });

    // -------------------------------------------------------------------------
    // SHEET C-202: EROSION & SEDIMENT CONTROL — PHASE 2 + SEEDING TABLE & E&SC DETAILS
    // -------------------------------------------------------------------------
    ctx.edit({
      type: "create_view",
      viewId: "view-c202-esc-p2",
      name: "E&SC Plan — Phase 2 Final Stabilization (1\" = 25')",
      viewType: "floor_plan",
      crop: siteCrop,
      props: {
        level: "Level 1",
        discipline: "civil",
        scale: 300,
        visualStyle: "wireframe",
        phaseId: "phase-esc-2",
        phaseFilterId: "pf-complete",
        viewBottomMm: Math.round(-6 * FT_MM),
        viewDepthMm: 0,
        categoryOverrides: {
          ...hideAllUtilities,
          "service:civil.storm": { visible: false },
          "civil.plant": { visible: false },
          lighting_fixtures: { visible: false },
          "civil.dumpster_enclosure": { visible: false },
          "civil.bollard": { visible: false },
          "civil.ada_curb_ramp": { visible: false },
          tags: { visible: false },
        },
        civilSite: { mode: "esc", maskBuildingInterior: true, escStageId: "esc-stage-2", showLegend: true },
      },
    });
    const c202PlanBox = placeTopLeft(ctx, c202, "view-c202-esc-p2", 32, 32, "with_line");
    const c202RightX = Math.max(c202PlanBox.rightMm + 22, 385);
    const c202Seed = civil.placeNarrativeBlock(ctx, c202, { x: mm(c202RightX), y: mm(32) }, "civil_esc_seeding_table", {
      id: "tbl-c202-seeding",
      projectName: "Sample Commerce Park",
    });
    const c202DtlY = c202Seed.kind === "table" ? Math.max(32 + c202Seed.paperHeightMm + 26, 235) : 235;
    const dSf = civil.placeStandardDetail(ctx, c202, { x: mm(c202RightX), y: mm(c202DtlY) }, "builtin:detail_assembly:civil_esc_silt_fence", { parameters: { fabricHeightMm: inch(30) } });
    civil.placeStandardDetail(ctx, c202, { x: mm(c202RightX + dSf.paperWidthMm + 16), y: mm(c202DtlY) }, "builtin:detail_assembly:civil_esc_inlet_protection");
    civil.placeStandardDetail(ctx, c202, { x: mm(32), y: mm(Math.max(c202PlanBox.bottomMm + 24, 385)) }, "builtin:detail_assembly:civil_esc_construction_entrance");

    // -------------------------------------------------------------------------
    // SHEET C-301: UTILITY & STORM SEWER PROFILES (1"=50' H, 1"=5' V, HGL, CROSSINGS)
    // -------------------------------------------------------------------------
    const profStormA = documents.profileView(ctx, {
      id: "view-c301-prof-storm-a",
      name: "Storm Line A Profile — CI-1 to SMH-1 to SMH-2 to OF-1 (1\"=50' H, 1\"=5' V)",
      discipline: "civil",
      horizontalScale: 600,
      verticalScale: 60,
      startStation: ft(0),
      endStation: ft(240),
      minElevation: ft(90),
      maxElevation: ft(104),
      stationMajorStep: ft(50),
      elevationMajorStep: ft(2),
      series: [
        { id: "eg-a", label: "EXISTING GRADE", style: "dashed", points: [{ station: ft(0), elevation: ft(101.2) }, { station: ft(100), elevation: ft(100.5) }, { station: ft(200), elevation: ft(99.2) }, { station: ft(240), elevation: ft(98.4) }] },
        { id: "fg-a", label: "PROPOSED GRADE", style: "solid", points: [{ station: ft(0), elevation: ft(101.1) }, { station: ft(97), elevation: ft(100.7) }, { station: ft(178), elevation: ft(100.0) }, { station: ft(229), elevation: ft(98.4) }] },
        { id: "hgl-a", label: "10-YR HGL", style: "halftone", points: [{ station: ft(10), elevation: ft(98.0) }, { station: ft(97), elevation: ft(97.1) }, { station: ft(178), elevation: ft(96.3) }, { station: ft(229), elevation: ft(95.5) }] },
      ],
      structures: [
        { id: "p-ci1", label: "CI-1", station: ft(10), top: ft(101.1), bottom: ft(96.0), width: ft(4), inverts: [{ label: "OUT 15\"", elevation: ft(96.8) }] },
        { id: "p-smh1", label: "SMH-1", station: ft(97), top: ft(100.7), bottom: ft(95.4), width: ft(4), inverts: [{ label: "IN 15\"", elevation: ft(95.9) }, { label: "OUT 18\"", elevation: ft(95.7) }] },
        { id: "p-smh2", label: "SMH-2", station: ft(178), top: ft(100.0), bottom: ft(94.5), width: ft(4), inverts: [{ label: "IN 18\"", elevation: ft(94.9) }, { label: "OUT 18\"", elevation: ft(94.8) }] },
        { id: "p-of1", label: "OF-1", station: ft(229), top: ft(98.4), bottom: ft(94.0), width: ft(4), inverts: [{ label: "IN 18\"", elevation: ft(94.25) }] },
      ],
      runs: [
        { id: "pr-st101", label: "87 LF 15\" RCP", startStation: ft(10), startInvert: ft(96.8), endStation: ft(97), endInvert: ft(95.9), diameter: inch(15), slopeLabel: "1.03%" },
        { id: "pr-st103", label: "81 LF 18\" RCP", startStation: ft(97), startInvert: ft(95.7), endStation: ft(178), endInvert: ft(94.9), diameter: inch(18), slopeLabel: "0.99%" },
        { id: "pr-st105", label: "51 LF 18\" RCP", startStation: ft(178), startInvert: ft(94.8), endStation: ft(229), endInvert: ft(94.25), diameter: inch(18), slopeLabel: "1.08%" },
      ],
      crossings: [
        { id: "xing-san-a", label: "8\" SANITARY (CLR 2.1')", station: ft(54), elevation: ft(93.4), diameter: inch(8) },
      ],
      bands: [
        { label: "PROPOSED", values: [{ station: ft(0), text: "101.10" }, { station: ft(100), text: "100.70" }, { station: ft(150), text: "100.30" }, { station: ft(200), text: "99.30" }] },
        { label: "EXISTING", values: [{ station: ft(0), text: "101.20" }, { station: ft(100), text: "100.50" }, { station: ft(150), text: "99.85" }, { station: ft(200), text: "99.20" }] },
      ],
    });
    const profStormB = documents.profileView(ctx, {
      id: "view-c301-prof-storm-b",
      name: "Storm Branch B Profile — CI-2 to SMH-1 (1\"=50' H, 1\"=5' V)",
      discipline: "civil",
      horizontalScale: 600,
      verticalScale: 60,
      startStation: ft(0),
      endStation: ft(160),
      minElevation: ft(90),
      maxElevation: ft(104),
      stationMajorStep: ft(50),
      elevationMajorStep: ft(2),
      series: [
        { id: "eg-b", label: "EXISTING GRADE", style: "dashed", points: [{ station: ft(0), elevation: ft(102.0) }, { station: ft(80), elevation: ft(101.2) }, { station: ft(160), elevation: ft(100.4) }] },
        { id: "fg-b", label: "PROPOSED GRADE", style: "solid", points: [{ station: ft(0), elevation: ft(101.5) }, { station: ft(144), elevation: ft(100.7) }] },
        { id: "hgl-b", label: "10-YR HGL", style: "halftone", points: [{ station: ft(10), elevation: ft(98.2) }, { station: ft(144), elevation: ft(97.1) }] },
      ],
      structures: [
        { id: "p-ci2", label: "CI-2", station: ft(10), top: ft(101.5), bottom: ft(96.4), width: ft(4), inverts: [{ label: "OUT 15\"", elevation: ft(97.2) }] },
        { id: "p-smh1-b", label: "SMH-1", station: ft(144), top: ft(100.7), bottom: ft(95.4), width: ft(4), inverts: [{ label: "IN 15\"", elevation: ft(95.9) }] },
      ],
      runs: [
        { id: "pr-st102", label: "134 LF 15\" RCP", startStation: ft(10), startInvert: ft(97.2), endStation: ft(144), endInvert: ft(95.9), diameter: inch(15), slopeLabel: "0.97%" },
      ],
      bands: [
        { label: "PROPOSED", values: [{ station: ft(0), text: "101.50" }, { station: ft(50), text: "101.25" }, { station: ft(100), text: "100.95" }, { station: ft(150), text: "100.70" }] },
        { label: "EXISTING", values: [{ station: ft(0), text: "102.00" }, { station: ft(50), text: "101.50" }, { station: ft(100), text: "100.95" }, { station: ft(150), text: "100.45" }] },
      ],
    });
    const profSan = documents.profileView(ctx, {
      id: "view-c301-prof-san",
      name: "Sanitary Sewer Profile — SAN-CO-1 to SAN-MH-2 (1\"=50' H, 1\"=5' V)",
      discipline: "civil",
      horizontalScale: 600,
      verticalScale: 60,
      startStation: ft(0),
      endStation: ft(180),
      minElevation: ft(88),
      maxElevation: ft(104),
      stationMajorStep: ft(50),
      elevationMajorStep: ft(2),
      series: [
        { id: "eg-s", label: "EXISTING GRADE", style: "dashed", points: [{ station: ft(0), elevation: ft(101.6) }, { station: ft(90), elevation: ft(101.1) }, { station: ft(180), elevation: ft(100.5) }] },
        { id: "fg-s", label: "PROPOSED GRADE", style: "solid", points: [{ station: ft(0), elevation: ft(101.7) }, { station: ft(75), elevation: ft(101.1) }, { station: ft(155), elevation: ft(100.9) }] },
      ],
      structures: [
        { id: "p-co1", label: "SAN-CO-1", station: ft(12), top: ft(101.7), bottom: ft(94.0), width: ft(2), inverts: [{ label: "OUT 8\"", elevation: ft(94.2) }] },
        { id: "p-mh1", label: "SAN-MH-1", station: ft(80), top: ft(101.1), bottom: ft(93.3), width: ft(4), inverts: [{ label: "INV 8\"", elevation: ft(93.5) }] },
        { id: "p-mh2", label: "SAN-MH-2", station: ft(156), top: ft(100.9), bottom: ft(92.6), width: ft(4), inverts: [{ label: "INV 8\"", elevation: ft(92.8) }] },
      ],
      runs: [
        { id: "pr-san1", label: "58 LF 8\" PVC", startStation: ft(12), startInvert: ft(94.2), endStation: ft(80), endInvert: ft(93.5), diameter: inch(8), slopeLabel: "1.21%" },
        { id: "pr-san2", label: "56 LF 8\" PVC", startStation: ft(80), startInvert: ft(93.5), endStation: ft(156), endInvert: ft(92.8), diameter: inch(8), slopeLabel: "1.25%" },
      ],
      crossings: [
        { id: "xing-st-s", label: "15\" STORM (CLR 2.1')", station: ft(48), elevation: ft(96.4), diameter: inch(15) },
      ],
      bands: [
        { label: "PROPOSED", values: [{ station: ft(0), text: "101.70" }, { station: ft(50), text: "101.30" }, { station: ft(100), text: "101.00" }, { station: ft(150), text: "100.90" }] },
        { label: "EXISTING", values: [{ station: ft(0), text: "101.60" }, { station: ft(50), text: "101.30" }, { station: ft(100), text: "101.05" }, { station: ft(150), text: "100.70" }] },
      ],
    });
    const pABox = placeTopLeft(ctx, c301, profStormA, 38, 32, "with_line");
    placeTopLeft(ctx, c301, profStormB, Math.max(pABox.rightMm + 28, 435), 32, "with_line");
    const pSanBox = placeTopLeft(ctx, c301, profSan, 38, Math.max(pABox.bottomMm + 28, 295), "with_line");
    ctx.edit({
      type: "create_text_note",
      itemId: "note-c301-profiles",
      ownerId: c301,
      at: { x: Math.max(pSanBox.rightMm + 28, 435), y: Math.max(pABox.bottomMm + 28, 295) },
      width: 340,
      textSize: 2.6,
      paragraphs: [
        { runs: [{ text: "UTILITY & STORM SEWER PROFILE NOTES", bold: true }] },
        { runs: [{ text: "1. SCALES: 1\" = 50' HORIZONTAL, 1\" = 5' VERTICAL (10X VERTICAL EXAGGERATION)." }] },
        { runs: [{ text: "2. VERTICAL DATUM: NAVD88 (PROJECT ZERO = 102.00' NAVD88, BM-1 = 100.00')." }] },
        { runs: [{ text: "3. 10-YR HGL COMPUTED VIA FHWA HEC-22 ENERGY METHOD; FREEBOARD >= 1.0' AT ALL RIMS." }] },
        { runs: [{ text: "4. CROSSING CLEARANCES: 8\" SANITARY CROSSES 2.1' BELOW 15\" STORM INVERT (>= 18\" MIN)." }] },
        { runs: [{ text: "5. ALL STORM PIPES ASTM C76 CLASS III RCP WITH FLEXIBLE RUBBER GASKET JOINTS." }] },
      ],
    });

    // -------------------------------------------------------------------------
    // SHEET C-302: STORM DRAINAGE PLAN, CAPACITY/HGL SCHEDULES & INLET CURVE
    // -------------------------------------------------------------------------
    ctx.edit({
      type: "create_view",
      viewId: "view-c302-storm-plan",
      name: "Storm Drainage & Catchment Plan (1\" = 40')",
      viewType: "floor_plan",
      crop: siteCrop,
      props: {
        level: "Level 1",
        discipline: "civil",
        scale: 480,
        visualStyle: "wireframe",
        phaseId: "phase-new",
        phaseFilterId: "pf-complete",
        viewBottomMm: Math.round(-12 * FT_MM),
        viewDepthMm: 0,
        categoryOverrides: {
          ...hideEscAndPlants,
          ...hideAllUtilities,
          "civil.grading_surface": { visible: false },
          "civil.dumpster_enclosure": { visible: false },
          "civil.bollard": { visible: false },
          "civil.ada_curb_ramp": { visible: false },
          run_labels: { visible: false },
        },
        civilSite: { mode: "utilities", maskBuildingInterior: true, showLegend: false },
      },
    });
    const pipeCapSched = documents.schedule(ctx, {
      id: "view-sched-pipe-cap",
      template: "civil:schedule_template:storm_pipe_capacity_schedule",
      name: "10-YR STORM PIPE CAPACITY COMPUTATIONS",
    });
    const hglSched = documents.schedule(ctx, {
      id: "view-sched-hgl",
      template: "civil:schedule_template:storm_hgl_schedule",
      name: "10-YR HEC-22 HGL / EGL COMPUTATIONS",
    });
    const catchSched = documents.schedule(ctx, {
      id: "view-sched-catchments",
      template: "civil:schedule_template:storm_catchment_schedule",
      name: "STORM CATCHMENT SCHEDULE",
    });
    const c302CapBox = placeTopLeft(ctx, c302, pipeCapSched, 30, 22, "with_line");
    const c302HglBox = placeTopLeft(ctx, c302, hglSched, 30, Math.max(c302CapBox.bottomMm + 18, 155), "with_line");
    const c302LowerY = Math.max(c302HglBox.bottomMm + 22, 295);
    const c302PlanBox = placeTopLeft(ctx, c302, "view-c302-storm-plan", 30, c302LowerY, "with_line");
    const c302MidX = Math.max(c302PlanBox.rightMm + 16, 248);
    civil.placeInletChart(
      ctx,
      c302,
      { x: mm(c302MidX), y: mm(c302LowerY), width: mm(250), height: mm(175) },
      { id: "fig-c302-inlet-curve", title: "FHWA HEC-22 INLET CAPACITY CURVE", designHeadFt: 0.35, designFlowCfs: 2.25 },
    );
    const c302RightX = c302MidX + 266;
    const c302CatchBox = placeTopLeft(ctx, c302, catchSched, c302RightX, c302LowerY, "with_line");
    const detVal = (key: string) => {
      const v = detention.ok ? detention.run.values.find((r) => r.key === key)?.value : undefined;
      return typeof v === "number" ? v : 0;
    };
    ctx.edit({
      type: "create_text_note",
      itemId: "note-c302-detention",
      ownerId: c302,
      at: { x: c302RightX, y: Math.max(c302CatchBox.bottomMm + 16, c302LowerY + 95) },
      width: 285,
      textSize: 2.3,
      paragraphs: [
        { runs: [{ text: "TR-55 DETENTION ROUTING (MODIFIED PULS)", bold: true }] },
        { runs: [{ text: `10-YR 24-HR STORM, TIMED: ${rainfallIn.toFixed(2)} IN | 1.50 AC | CN=83 | Tc=10 MIN` }] },
        { runs: [{ text: `Q_in = ${detVal("peak_inflow_cfs").toFixed(2)} CFS | Q_out = ${detVal("peak_outflow_cfs").toFixed(2)} CFS | STAGE = ${detVal("peak_stage_ft").toFixed(2)}'` }] },
        { runs: [{ text: "OUTLET: 8\" ORIFICE (94.00') + 4.0' WEIR (97.20')." }] },
      ],
    });

    // -------------------------------------------------------------------------
    // SHEET C-401: LANDSCAPING, PHOTOMETRICS, EASEMENT, OPEN SPACE & SWEPT PATH
    // -------------------------------------------------------------------------
    ctx.edit({
      type: "create_view",
      viewId: "view-c401-landscape",
      name: "Landscape, Open Space & Buffer Plan (1\" = 35')",
      viewType: "floor_plan",
      crop: siteCrop,
      props: {
        level: "Level 1",
        discipline: "civil",
        scale: 420,
        visualStyle: "wireframe",
        phaseId: "phase-new",
        phaseFilterId: "pf-complete",
        viewBottomMm: Math.round(-6 * FT_MM),
        viewDepthMm: 0,
        categoryOverrides: {
          ...hideAllStorm,
          ...hideAllUtilities,
          "civil.grading_surface": { visible: false },
          "civil.esc_construction_entrance": { visible: false },
          "civil.esc_inlet_protection": { visible: false },
          "civil.plant": { visible: true },
          lighting_fixtures: { visible: false },
          tags: { visible: false },
        },
        civilSite: { mode: "landscaping", maskBuildingInterior: true, showLegend: true },
      },
    });
    ctx.edit({
      type: "create_view",
      viewId: "view-c401-photometrics",
      name: "Site Photometrics & Fire-Truck Swept Path Plan (1\" = 35')",
      viewType: "floor_plan",
      crop: siteCrop,
      props: {
        level: "Level 1",
        discipline: "civil",
        scale: 420,
        visualStyle: "wireframe",
        phaseId: "phase-new",
        phaseFilterId: "pf-complete",
        viewBottomMm: Math.round(-6 * FT_MM),
        viewDepthMm: 0,
        categoryOverrides: {
          ...hideAllStorm,
          ...hideAllUtilities,
          "civil.grading_surface": { visible: false },
          "civil.esc_construction_entrance": { visible: false },
          "civil.esc_inlet_protection": { visible: false },
          "civil.plant": { visible: false },
          lighting_fixtures: { visible: true },
          tags: { visible: false },
        },
        civilSite: { mode: "photometrics", maskBuildingInterior: true, showSweptPath: true, showLegend: false },
      },
    });
    electrical.enablePhotometricOverlay(ctx, "view-c401-photometrics", {
      mode: "site",
      showContours: true,
      showGridValues: true,
      showFailingHighlights: true,
      gridSpacing: ft(20),
      contourLevels: [0.5, 1.0, 2.0, 4.0],
    });

    const plantSchedView = documents.schedule(ctx, {
      id: "view-sched-plants-c401",
      template: "civil:schedule_template:site_plant_schedule",
      name: "PLANT SCHEDULE",
    });
    const landscapeCompView = documents.formSchedule(ctx, {
      id: "view-sched-landscape-comp",
      kind: "civil_landscape_compliance",
      name: "LANDSCAPE & BUFFER COMPLIANCE",
    });
    const extLumSchedView = documents.formSchedule(ctx, {
      id: "view-sched-ext-lum",
      kind: "exterior_luminaire_schedule",
      name: "EXTERIOR SITE LUMINAIRE SCHEDULE",
    });
    const extPhotoSummaryView = documents.formSchedule(ctx, {
      id: "view-sched-ext-photo",
      kind: "exterior_photometrics_summary",
      name: "EXTERIOR SITE PHOTOMETRICS SUMMARY",
    });

    const c401LsBox = placeTopLeft(ctx, c401, "view-c401-landscape", 30, 24, "with_line");
    placeTopLeft(ctx, c401, "view-c401-photometrics", 30, Math.max(c401LsBox.bottomMm + 24, 290), "with_line");
    const c401RightX = Math.max(c401LsBox.rightMm + 20, 295);
    const c401PlantBox = placeTopLeft(ctx, c401, plantSchedView, c401RightX, 24, "with_line");
    const c401CompBox = placeTopLeft(ctx, c401, landscapeCompView, c401RightX, Math.max(c401PlantBox.bottomMm + 16, 150), "with_line");
    const c401LumBox = placeTopLeft(ctx, c401, extLumSchedView, c401RightX, Math.max(c401CompBox.bottomMm + 16, 275), "with_line");
    placeTopLeft(ctx, c401, extPhotoSummaryView, c401RightX, Math.max(c401LumBox.bottomMm + 16, 395), "with_line");

    const landXmlExport = civil.exportLandXml(ctx, { linearUnit: "foot", includeSurfaces: true });
    const tcVal = tc.ok ? tc.run.values.find((v) => v.key === "tc_min")?.value : undefined;
    const hglOk = hgl.ok;
    const inletOk = inlet.ok;
    const photoStatus = sitePhotometrics.ok ? sitePhotometrics.run.values.find((v) => v.key === "status")?.value : undefined;

    ctx.report("Commercial Site Plan Showcase Summary", {
      sheets: ["C-001", "C-002", "C-101", "C-102", "C-103", "C-104", "C-201", "C-202", "C-301", "C-302", "C-401"],
      proposedSurfaceId,
      padCenterElevationFt: padCenter ? Number((PROJECT_BASE_ELEV_FT + padCenter.elevationMm / FT_MM).toFixed(2)) : null,
      earthwork: {
        adjustedCutYd3: Number(ewVal("adjusted_cut_yd3").toFixed(1)),
        adjustedFillYd3: Number(ewVal("adjusted_fill_yd3").toFixed(1)),
        adjustedNetYd3: Number(ewVal("adjusted_net_yd3").toFixed(1)),
      },
      hydraulics: {
        tcMin: tcVal,
        hglOk,
        inletOk,
        stormDepthIn: rainfallIn,
        detentionPeakInflowCfs: Number(detVal("peak_inflow_cfs").toFixed(2)),
        detentionPeakOutflowCfs: Number(detVal("peak_outflow_cfs").toFixed(2)),
        stormHydraulicsOk: stormHydraulics !== null,
      },
      utilities: {
        fireFlowGpm: Math.round(ffVal("required_fire_flow_gpm")),
        waterAvgGpd: Math.round(udVal("water_avg_gpd")),
        sanitaryAvgGpd: Math.round(udVal("sanitary_avg_gpd")),
        fireMainVelocityFps: Number(Number(fhVel).toFixed(2)),
        sanitaryFullVelocityFps: Number(Number(sanVel).toFixed(2)),
        siteUtilitiesChecked: siteUtilities !== null,
      },
      siteCompliance: {
        siteStatsOk: siteStats.ok,
        escTakeoffOk: escTakeoff.ok,
        landscapeOk: landscape.ok,
        sweptPathOk: sweptPath.ok,
        photometricsStatus: photoStatus ?? "checked",
        landXmlChars: typeof landXmlExport === "string" ? landXmlExport.length : JSON.stringify(landXmlExport).length,
      },
    });
  },
});
