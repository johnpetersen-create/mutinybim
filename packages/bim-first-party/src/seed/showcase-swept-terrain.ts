// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { CREATE_FEATURE_LINE, DESIGN_VEHICLES, IMPORT_LANDXML_SURFACES, trackWidthMmOf } from "@permitzip/bim-pack-civil";

// C-107 is a separate test pad east of the campus. Both lanes start flat,
// then rise 6% (north) and 12% (south) from easting 600 m. LandXML is N,E,Z.
const ramp = `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units>
<Surfaces><Surface name="C107 Ramp"><Definition surfType="TIN"><Pnts>
<P id="1">391 588 0</P><P id="2">391 600 0</P><P id="3">391 612 1.44</P>
<P id="4">397 588 0</P><P id="5">397 600 0</P><P id="6">397 612 1.44</P>
<P id="7">403 588 0</P><P id="8">403 600 0</P><P id="9">403 612 0.72</P>
<P id="10">409 588 0</P><P id="11">409 600 0</P><P id="12">409 612 0.72</P>
</Pnts><Faces>
<F>1 2 5</F><F>1 5 4</F><F>2 3 6</F><F>2 6 5</F>
<F>4 5 8</F><F>4 8 7</F><F>5 6 9</F><F>5 9 8</F>
<F>7 8 11</F><F>7 11 10</F><F>8 9 12</F><F>8 12 11</F>
</Faces></Definition></Surface></Surfaces></LandXML>`;

export function showcaseSweptTerrain(): readonly Command[] {
  const groupId = "group-c107";
  const sheetId = "sheet-c107";
  const viewId = "view-c107";
  const padsId = "view-c107-pads";
  const terrain = { surfaceId: "gs-c107-ramp", maxGradePct: 10 };
  // Two 4 x 4 ft pads between the routes, on the flat approach at project zero.
  const pad = (elementId: string, xMm: number, topMm: number): Command => ({
    type: "create_element", elementId, kind: "slab", levelId: "L1", typeId: "type-slab-civil-concrete",
    placement: { kind: "area", outline: [[0, 0], [1219, 0], [1219, 1219], [0, 1219]].map(([dx = 0, dy = 0]) => ({ x: xMm + dx, y: 399400 + dy })) },
    baseOffsetMm: topMm, size: { thicknessMm: 102 },
  });
  const lane = (id: string, name: string, yMm: number): Command => ({
    type: CREATE_FEATURE_LINE, id, name, levelId: "L1", role: "swept_path", sweptPathTerrain: terrain,
    // Keep the break in grade in the 3D path as well as the underlying TIN.
    vertices: [597000, 600000, 609000].map(xMm => ({ xMm, yMm, relativeToSurfaceId: terrain.surfaceId })),
  });
  const note = (id: string, y: number, size: number, text: string, bold = false): Command => ({
    type: "create_text_note", itemId: "c107-" + id, ownerId: sheetId, at: { x: 45, y }, width: 700,
    textSize: size, paragraphs: [{ runs: [{ text, bold }] }],
  });
  return [
    { type: "create_group", groupId, name: "C-107 Truck ramp study", defaultVisibility: "hide" },
    { type: IMPORT_LANDXML_SURFACES, landXml: ramp, levelId: "L1" },
    lane("fl-c107-a", "A  /  SU-30", 406000),
    lane("fl-c107-b", "B  /  SU-30", 394000),
    pad("slab-c107-flush", 590000, 0),
    pad("slab-c107-raised", 594000, 152),
    { type: "assign_elements_to_group", ids: [terrain.surfaceId, "fl-c107-a", "fl-c107-b", "slab-c107-flush", "slab-c107-raised"], groupId },
    {
      type: "create_view", viewId, name: "SU-30 ramp grades", viewType: "floor_plan",
      crop: { min: { x: 585000, y: 389000 }, max: { x: 615000, y: 411000 } },
      props: {
        discipline: "civil", level: "Level 1", scale: 60, groupDisplay: { [groupId]: "show" },
        civilSite: { mode: "grading", maskBuildingInterior: false, showLegend: false, showSweptPath: true },
      },
    },
    { type: "create_3d_view", viewId: padsId, name: "Pads on graded ground", lookFrom: "south_west", projection: "orthographic", showCropBox: false,
      cropBox: { center: { x: 592600, y: 400000, z: 100 }, halfSize: { x: 4400, y: 2600, z: 700 }, rotationDeg: 0 } },
    { type: "set_view_properties", viewId: padsId, props: { discipline: "civil", detailLevel: "fine", groupDisplay: { [groupId]: "show" } } },
    { type: "create_sheet", sheetId, number: "C-107", name: "TRUCK RAMP GRADES", discipline: "civil", group: "Civil", sortOrder: 57 },
    { type: "place_viewport", viewportId: "vp-c107", sheetId, viewId, center: { x: 385, y: 300 }, scale: 60, title: "none" },
    { type: "place_viewport", viewportId: "vp-c107-pads", sheetId, viewId: padsId, center: { x: 720, y: 180 }, scale: 72 },
    note("title", 42, 6, "SU-30   /   Which ramp exceeds the grade limit?", true),
    note("limit", 62, 4, `Project input   /   ${terrain.maxGradePct}% maximum grade for this synthetic study. No code limit assumed.`, true),
    note("route", 78, 3.5, "Both routes run east from the flat approach. Station zero is the starting front axle. The heavy outline shows the first conflict or the final pose."),
    note("method", 510, 3.5, "Grade is the rise between axles divided by the wheelbase. The marker identifies the first failing sample. Short features can fall between samples."),
    note("replay", 527, 3.5, "Grade only   /   Run civil-swept-terrain on Showcase to compare both SU-30 routes and a read-time custom truck on route B. Saved lines are unchanged."),
    note("pads", 94, 3.5, "Pads   /   The west pad's top is flush with the ground. The east pad rises 152 mm above it. Both show over the ground in 3D views and stills."),
    ...clearanceCases(),
    ...seamStudy(),
  ];
}

// Seven independent terrain cases. Local x=0 is the initial front axle. Place
// breaks at the SU-30 front axle, wheelbase midpoint and rear axle in metres.
function clearanceCases(): readonly Command[] {
  const groupId = "group-c108", viewId = "view-c108", sheetId = "sheet-c108";
  const cases = [
    { id: "cross", label: "3% cross slope limit", east: 630, north: 407.5, limits: { maxCrossSlopePct: 3 }, gap: false,
      // A shoulder drop gives SU-30’s inferred wheel centres 5% cross slope;
      // measured 1800 mm centres remain on the flat. Same path/body/3% limit.
      z: (_x: number, y: number) => y <= -1 ? -0.1072896 : y >= -0.95 ? 0 : -0.1072896 * (-0.95 - y) / 0.05 },
    { id: "crest", label: "250 mm clearance", east: 652, north: 407.5, limits: { groundClearanceMm: 250 }, gap: false,
      z: (x: number) => -0.10 * Math.abs(x + 3.048) },
    { id: "grade-gap", label: "10% grade + gap", east: 630, north: 402.5, limits: { maxGradePct: 5 },
      gap: true, z: (x: number) => 0.10 * x },
    { id: "mild-gap", label: "2% grade + gap", east: 652, north: 402.5, limits: { maxGradePct: 5 },
      gap: true, z: (x: number) => 0.02 * x },
    // A 470 mm drop between the 10 ft and 15 ft stations on a 20 ft route.
    { id: "trench", label: "6% grade limit", east: 641, north: 397.5, limits: { maxGradePct: 6 }, gap: false,
      z: (x: number) => x === 3.53 || x === 4.406 ? -0.47 : 0 },
    { id: "front", label: "5 deg approach", east: 630, north: 392.5, limits: { approachAngleDeg: 5 }, gap: false,
      z: (x: number) => 0.20 * Math.max(x, 0) },
    { id: "rear", label: "5 deg departure", east: 652, north: 392.5, limits: { departureAngleDeg: 5 }, gap: false,
      z: (x: number) => 0.20 * Math.max(-x - 6.096, 0) },
  ];
  const surfaces = cases.map(({ id, east, north, z, gap }) => {
    const xs = id === "trench" ? [-9, 3.528, 3.53, 4.406, 4.408, 9] : [-9, -6.096, -3.048, 0, 6];
    // Leave a 100 mm strip unsupported between the centre and wheel probes.
    // Each half has its own faces; no triangle spans the gap.
    const strips = gap ? [[-1.5, 0.4], [0.5, 1.5]] : id === "cross" ? [[-1.5, -1, -0.95, 1.5]] : [[-1.5, 1.5]];
    const base = (strip: number) => 1 + xs.length * strips.slice(0, strip).reduce((n, ys) => n + ys.length, 0);
    const points = strips.flatMap((ys, strip) => xs.flatMap((x, i) => ys.map((y, j) =>
      `<P id="${base(strip) + ys.length * i + j}">${north + y} ${east + x} ${z(x, y)}</P>`)));
    const faces = strips.flatMap((ys, strip) => xs.slice(1).flatMap((_, i) => ys.slice(1).map((_, j) => {
      const a = base(strip) + ys.length * i + j, b = a + ys.length;
      return `<F>${a} ${b} ${b + 1}</F><F>${a} ${b + 1} ${a + 1}</F>`;
    })));
    return `<Surface name="C108 ${id}"><Definition surfType="TIN"><Pnts>${points.join("")}</Pnts><Faces>${faces.join("")}</Faces></Definition></Surface>`;
  });
  const landXml = `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces>${surfaces.join("")}</Surfaces></LandXML>`;
  const lines = cases.map(({ id, label, east, north, limits }): Command => ({
    type: CREATE_FEATURE_LINE, id: "fl-c108-" + id, name: "SU-30  /  " + label, levelId: "L1", role: "swept_path",
    sweptPathTerrain: { surfaceId: "gs-c108-" + id, ...limits },
    vertices: [east, east + (id === "trench" ? 6.096 : 3)].map(x => ({ xMm: x * 1000, yMm: north * 1000, relativeToSurfaceId: "gs-c108-" + id })),
  }));
  const note = (id: string, y: number, text: string, title = false): Command => ({
    type: "create_text_note", itemId: "c108-" + id, ownerId: sheetId, at: { x: 45, y }, width: 700,
    textSize: title ? 6 : 4, paragraphs: [{ runs: [{ text, bold: title }] }],
  });
  return [
    { type: "create_group", groupId, name: "C-108 Truck clearance cases", defaultVisibility: "hide" },
    { type: IMPORT_LANDXML_SURFACES, landXml, levelId: "L1" },
    ...lines,
    { type: "assign_elements_to_group", ids: cases.flatMap(({ id }) => ["gs-c108-" + id, "fl-c108-" + id]), groupId },
    { type: "create_view", viewId, name: "SU-30 terrain clearance", viewType: "floor_plan",
      crop: { min: { x: 617000, y: 389000 }, max: { x: 661000, y: 411000 } },
      props: {
        discipline: "civil", level: "Level 1", scale: 70, groupDisplay: { [groupId]: "show" },
        civilSite: { mode: "grading", maskBuildingInterior: false, showLegend: false, showSweptPath: true },
      },
    },
    { type: "create_sheet", sheetId, number: "C-108", name: "TRUCK CLEARANCE STUDIES", discipline: "civil", group: "Civil", sortOrder: 58 },
    { type: "place_viewport", viewportId: "vp-c108", sheetId, viewId, center: { x: 385, y: 272 }, northArrowOffsetMm: { x: -108, y: -45 }, scale: 70, title: "none" },
    note("title", 42, "SU-30   /   Measured conflicts and missing ground", true),
    note("top", 65, "Top row   /   The 5% slope between assumed wheel centers exceeds the 3% limit. At 1800 mm measured spacing both wheels stay level. The crest rises 304.8 mm against 250 mm clearance."),
    note("middle", 84, "Second row   /   The 10% grade exceeds the 5% limit. The 2% grade does not. Both have a 100 mm gap with unknown ground."),
    note("trench", 103, "Third row   /   The 880 mm trench falls between stations 1524 mm apart. Both that request and the default 300 mm check flag the 6% grade limit at 3.6 m."),
    note("bottom", 510, "Fourth row   /   A 20% slope tests each overhang.    Bottom row   /   2% cross slope limit. The left wheel is 0.0005 mm north of the seam, then on it."),
    note("replay", 528, "Synthetic limits. Run civil-swept-terrain to repeat the face-order seam study with a 2200 mm track. Verify ground between samples."),
  ];
}

// Each viewport isolates one of the four alternate surfaces. The SU-30
// overlay and the script's measured carrier test the same left-wheel seam.
function seamStudy(): readonly Command[] {
  const groupId = "group-c108-seam", ox = 690000, oy = 397500;
  const cases = [
    { id: "low", label: "Low first", seam: 1099.9995, upper: 100, reverse: false },
    { id: "high", label: "High first", seam: 1099.9995, upper: 100, reverse: true },
    { id: "exact", label: "Exact step", seam: 1100, upper: 100, reverse: false },
    { id: "flat", label: "Equal heights", seam: 1100, upper: 0, reverse: false },
  ] as const;
  const surfaces = cases.map(({ id, seam, upper, reverse }) => {
    const strips = [[-4000,seam,0],[seam,4000,upper]] as const;
    const points = strips.flatMap(([lo,hi,z],i) =>
      [[-6500,lo],[6500,lo],[6500,hi],[-6500,hi]].map(([x=0,y=0],j) =>
        `<P id="${i*4+j+1}">${oy+y} ${ox+x} ${z}</P>`));
    const faces = ["1 2 3","1 3 4","5 6 7","5 7 8"];
    if (reverse) faces.reverse();
    return `<Surface name="C108 seam ${id}"><Definition surfType="TIN"><Pnts>${points.join("")}</Pnts><Faces>${faces.map(f=>`<F>${f}</F>`).join("")}</Faces></Definition></Surface>`;
  });
  const landXml = `<LandXML version="1.2"><Units><Metric linearUnit="millimeter"/></Units><Surfaces>${surfaces.join("")}</Surfaces></LandXML>`;
  // Offset the preset truck from the script route to locate its left
  // wheels at y = 1100 mm and keep both bumpers on the 13 m test pad.
  const yMm = oy + 1100 - trackWidthMmOf(DESIGN_VEHICLES.su_30) / 2;
  const views = cases.flatMap(({ id, label }, i): Command[] => {
    const viewId = "view-c108-seam-" + id, line = "fl-c108-seam-" + id;
    const surfaceId = "gs-c108-seam-" + id, group = groupId + "-" + id;
    return [
      { type: "create_group", groupId: group, name: "C-108 seam " + label, defaultVisibility: "hide" },
      { type: CREATE_FEATURE_LINE, id: line, name: "SU-30  /  " + label, levelId: "L1", role: "swept_path",
        sweptPathTerrain: { surfaceId, maxCrossSlopePct: 2 },
        vertices: [1800, 3000].map(x => ({ xMm: ox + x, yMm, relativeToSurfaceId: surfaceId })) },
      { type: "assign_elements_to_group", groupId: group, ids: [surfaceId, line] },
      { type: "create_view", viewId, name: "Seam support " + label, viewType: "floor_plan",
        crop: { min: { x: ox - 12000, y: oy - 4800 }, max: { x: ox + 15600, y: oy + 4800 } },
        props: {
          discipline: "civil", level: "Level 1", scale: 165, groupDisplay: { [group]: "show" },
          civilSite: { mode: "grading", maskBuildingInterior: false, showLegend: false, showSweptPath: true },
        },
      },
      { type: "place_viewport", viewportId: "vp-c108-seam-" + id, sheetId: "sheet-c108", viewId,
        center: { x: 124 + i * 174, y: 468 }, northArrowOffsetMm: { x: 17, y: -45 }, scale: 165, title: "none" },
    ];
  });
  return [
    { type: "create_group", groupId, name: "C-108 sampled seam script study", defaultVisibility: "hide" },
    { type: IMPORT_LANDXML_SURFACES, landXml, levelId: "L1" },
    { type: CREATE_FEATURE_LINE, id: "fl-c108-seam", name: "Sampled seam carrier (script)", levelId: "L1", role: "swept_path",
      vertices: [0,1200].map(x=>({xMm:ox+x,yMm:oy,relativeToSurfaceId:"gs-c108-seam-low"})) },
    { type: "assign_elements_to_group", groupId, ids: ["fl-c108-seam"] },
    ...views,
  ];
}
