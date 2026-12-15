import type { DetailAssemblyDef } from "@permitzip/bim-kernel";

/**
 * Standard 2D mechanical detailing assemblies contributed by the Mechanical
 * add-on (`DETAIL_ASSEMBLY_POINT`).
 *
 * Geometry is authored in local model millimetres relative to `(0, 0)` and
 * uses only verified `bim-pack-mechanical` and kernel `DETAIL_COMPONENTS`
 * symbols, following SMACNA HVAC Duct Construction Standards (4th Ed.),
 * ASHRAE Fundamentals, and MSS SP-58 pipe hanger conventions.
 */

const IN = 25.4;

export const MECHANICAL_DETAIL_ASSEMBLIES: readonly DetailAssemblyDef[] = [
  {
    id: "mechanical.duct_branch_takeoff_45",
    name: "45° Duct Branch Takeoff w/ Volume Damper",
    discipline: "mechanical",
    category: "duct_fittings",
    description: "Rectangular main duct with 45° shoe tap branch takeoff, manual quadrant volume balancing damper, and flow direction arrows.",
    standardRef: "SMACNA 4th Ed. Fig. 4-6 (45° Entry Tap)",
    defaultScale: 12,
    widthMm: 1400,
    heightMm: 950,
    items: [
      // Main trunk duct bottom and top walls (18" wide trunk running horizontally)
      { id: "main-bot", kind: "line", points: [{ x: 0, y: 0 }, { x: 1200, y: 0 }], lineStyle: { weight: "wide" } },
      { id: "main-top-l", kind: "line", points: [{ x: 0, y: 450 }, { x: 350, y: 450 }], lineStyle: { weight: "wide" } },
      { id: "main-top-r", kind: "line", points: [{ x: 800, y: 450 }, { x: 1200, y: 450 }], lineStyle: { weight: "wide" } },
      // Main trunk centerline
      { id: "main-cl", kind: "line", points: [{ x: -40, y: 225 }, { x: 1240, y: 225 }], lineStyle: { weight: "thin", pattern: "center" } },
      // 45° entry shoe collar transitioning into vertical branch duct (12" branch)
      { id: "shoe-left", kind: "polyline", points: [{ x: 350, y: 450 }, { x: 475, y: 575 }, { x: 475, y: 920 }], lineStyle: { weight: "wide" } },
      { id: "shoe-right", kind: "polyline", points: [{ x: 800, y: 450 }, { x: 775, y: 575 }, { x: 775, y: 920 }], lineStyle: { weight: "wide" } },
      // Branch collar seam line at shoe transition
      { id: "collar-seam", kind: "line", points: [{ x: 475, y: 575 }, { x: 775, y: 575 }], lineStyle: { weight: "thin", pattern: "dashed" } },
      // Branch centerline
      { id: "branch-cl", kind: "line", points: [{ x: 625, y: 225 }, { x: 625, y: 950 }], lineStyle: { weight: "thin", pattern: "center" } },
      // Manual quadrant volume damper in branch duct (2x duct width downstream of tap)
      {
        id: "damper",
        kind: "component",
        at: { x: 475, y: 650 },
        component: { symbolId: "mechanical.volume_damper", widthMm: 300, heightMm: 180 },
      },
      // Airflow direction arrows in main and branch
      {
        id: "arrow-main",
        kind: "component",
        at: { x: 110, y: 185 },
        component: { symbolId: "flow_arrow", widthMm: 180, heightMm: 80 },
      },
      {
        id: "arrow-branch",
        kind: "component",
        at: { x: 665, y: 740 },
        component: { symbolId: "flow_arrow", widthMm: 140, heightMm: 65, rotationDeg: 90 },
      },
      // Break lines at main duct ends
      {
        id: "break-l",
        kind: "component",
        at: { x: 0, y: 0 },
        component: { symbolId: "break_line", widthMm: 450, heightMm: 70, rotationDeg: 90 },
      },
      {
        id: "break-r",
        kind: "component",
        at: { x: 1200, y: 450 },
        component: { symbolId: "break_line", widthMm: 450, heightMm: 70, rotationDeg: -90 },
      },
      // Engineering callout notes
      {
        id: "note-shoe",
        kind: "text_note",
        at: { x: 860, y: 690 },
        width: 55,
        text: "45° SHOE TAP PER SMACNA FIG. 4-6; SEAL CLASS A AT COLLAR",
        leader: { x: 785, y: 520 },
      },
      {
        id: "note-vd",
        kind: "text_note",
        at: { x: 860, y: 860 },
        width: 55,
        text: "MANUAL VOLUME DAMPER W/ LOCKING QUADRANT & 2\" STANDOFF",
        leader: { x: 775, y: 740 },
      },
    ],
  },
  {
    id: "mechanical.duct_90_tee_split",
    name: "90° Duct Tee / Bullhead Split w/ Volume Dampers",
    discipline: "mechanical",
    category: "duct_fittings",
    description: "90° rectangular main-to-dual-branch bullhead tee with curved throat radii, splitter vane, and balancing volume dampers on each branch.",
    standardRef: "SMACNA 4th Ed. Fig. 4-6 / ASHRAE Fundamentals Ch. 21",
    defaultScale: 12,
    widthMm: 1500,
    heightMm: 1000,
    items: [
      // Supply riser trunk entering from bottom (centerline x = 700)
      { id: "trunk-l", kind: "line", points: [{ x: 500, y: 0 }, { x: 500, y: 360 }], lineStyle: { weight: "wide" } },
      { id: "trunk-r", kind: "line", points: [{ x: 900, y: 0 }, { x: 900, y: 360 }], lineStyle: { weight: "wide" } },
      // Top continuous back wall of tee
      { id: "tee-top", kind: "line", points: [{ x: 0, y: 820 }, { x: 1400, y: 820 }], lineStyle: { weight: "wide" } },
      // Left and right branch bottom walls
      { id: "branch-l-bot", kind: "line", points: [{ x: 0, y: 510 }, { x: 350, y: 510 }], lineStyle: { weight: "wide" } },
      { id: "branch-r-bot", kind: "line", points: [{ x: 1050, y: 510 }, { x: 1400, y: 510 }], lineStyle: { weight: "wide" } },
      // Radius throat curves (R = 150 mm) at both inner tee corners
      { id: "throat-l", kind: "arc", points: [{ x: 350, y: 360 }, { x: 500, y: 360 }, { x: 350, y: 510 }], ccw: true, lineStyle: { weight: "wide" } },
      { id: "throat-r", kind: "arc", points: [{ x: 1050, y: 360 }, { x: 1050, y: 510 }, { x: 900, y: 360 }], ccw: true, lineStyle: { weight: "wide" } },
      // Center splitter baffle at top of bullhead tee
      { id: "splitter", kind: "line", points: [{ x: 700, y: 820 }, { x: 700, y: 590 }], lineStyle: { weight: "medium" } },
      // Centerlines
      { id: "cl-trunk", kind: "line", points: [{ x: 700, y: -30 }, { x: 700, y: 665 }], lineStyle: { weight: "thin", pattern: "center" } },
      { id: "cl-branch", kind: "line", points: [{ x: -30, y: 665 }, { x: 1430, y: 665 }], lineStyle: { weight: "thin", pattern: "center" } },
      // Volume balancing dampers on left and right branches
      {
        id: "vd-left",
        kind: "component",
        at: { x: 120, y: 510 },
        component: { symbolId: "mechanical.volume_damper", widthMm: 180, heightMm: 310 },
      },
      {
        id: "vd-right",
        kind: "component",
        at: { x: 1100, y: 510 },
        component: { symbolId: "mechanical.volume_damper", widthMm: 180, heightMm: 310 },
      },
      // Flow arrows (trunk up, left & right out)
      {
        id: "arrow-in",
        kind: "component",
        at: { x: 740, y: 100 },
        component: { symbolId: "flow_arrow", widthMm: 160, heightMm: 70, rotationDeg: 90 },
      },
      {
        id: "arrow-l",
        kind: "component",
        at: { x: 470, y: 700 },
        component: { symbolId: "flow_arrow", widthMm: 140, heightMm: 60, rotationDeg: 180 },
      },
      {
        id: "arrow-r",
        kind: "component",
        at: { x: 930, y: 635 },
        component: { symbolId: "flow_arrow", widthMm: 140, heightMm: 60 },
      },
      // Callouts
      {
        id: "note-throat",
        kind: "text_note",
        at: { x: 20, y: 260 },
        width: 55,
        text: "RADIUS THROAT R >= 6\" (150 MM) MIN. BOTH BRANCHES",
        leader: { x: 455, y: 465 },
      },
      {
        id: "note-vd",
        kind: "text_note",
        at: { x: 960, y: 260 },
        width: 58,
        text: "PROVIDE VOLUME DAMPERS ON BOTH BRANCHES & SPLITTER AT TEE",
        leader: { x: 1180, y: 510 },
      },
    ],
  },
  {
    id: "mechanical.duct_offset_45",
    name: "45° Duct Offset Transition w/ Acoustic Liner",
    discipline: "mechanical",
    category: "duct_fittings",
    description: "Rectangular duct 45° elevation/plan offset transition around an obstruction, with 1\" internal acoustic liner strips and flow direction arrows.",
    standardRef: "SMACNA 4th Ed. Fig. 4-7 (Offsets & Transitions)",
    defaultScale: 12,
    widthMm: 1500,
    heightMm: 950,
    items: [
      // Outer duct shell top and bottom walls stepping up by 350 mm at 45°
      {
        id: "duct-top",
        kind: "polyline",
        points: [{ x: 0, y: 350 }, { x: 420, y: 350 }, { x: 770, y: 700 }, { x: 1350, y: 700 }],
        lineStyle: { weight: "wide" },
      },
      {
        id: "duct-bot",
        kind: "polyline",
        points: [{ x: 0, y: 0 }, { x: 565, y: 0 }, { x: 915, y: 350 }, { x: 1350, y: 350 }],
        lineStyle: { weight: "wide" },
      },
      // Transverse slip-and-drive joint lines at transition ends
      { id: "joint-1", kind: "line", points: [{ x: 420, y: 0 }, { x: 420, y: 350 }], lineStyle: { weight: "thin", pattern: "dashed" } },
      { id: "joint-2", kind: "line", points: [{ x: 915, y: 350 }, { x: 915, y: 700 }], lineStyle: { weight: "thin", pattern: "dashed" } },
      // Centerline along offset path
      {
        id: "cl-offset",
        kind: "polyline",
        points: [{ x: -30, y: 175 }, { x: 492.5, y: 175 }, { x: 842.5, y: 525 }, { x: 1380, y: 525 }],
        lineStyle: { weight: "thin", pattern: "center" },
      },
      // Internal 1" acoustic duct liner strips along straight sections
      {
        id: "liner-in",
        kind: "component",
        at: { x: 20, y: 325 },
        component: { symbolId: "mechanical.duct_liner_section", widthMm: 380, heightMm: IN },
      },
      {
        id: "liner-out",
        kind: "component",
        at: { x: 935, y: 675 },
        component: { symbolId: "mechanical.duct_liner_section", widthMm: 390, heightMm: IN },
      },
      // Structural beam obstruction shown hatched below raised duct
      {
        id: "beam-obstruction",
        kind: "region",
        points: [{ x: 960, y: 20 }, { x: 1220, y: 20 }, { x: 1220, y: 260 }, { x: 960, y: 260 }],
        fill: { pattern: "crosshatch", spacingMm: 2.2 },
        lineStyle: { weight: "medium" },
      },
      // Flow arrows
      {
        id: "arrow-1",
        kind: "component",
        at: { x: 120, y: 135 },
        component: { symbolId: "flow_arrow", widthMm: 160, heightMm: 75 },
      },
      {
        id: "arrow-2",
        kind: "component",
        at: { x: 1050, y: 485 },
        component: { symbolId: "flow_arrow", widthMm: 160, heightMm: 75 },
      },
      // Engineering notes
      {
        id: "note-angle",
        kind: "text_note",
        at: { x: 60, y: 790 },
        width: 60,
        text: "MAX 45° OFFSET ANGLE (30° PREFERRED WHERE SPACE PERMITS)",
        leader: { x: 590, y: 520 },
      },
      {
        id: "note-liner",
        kind: "text_note",
        at: { x: 760, y: 880 },
        width: 58,
        text: "1\" ACOUSTIC DUCT LINER W/ WELD PINS & METAL NOSING",
        leader: { x: 1120, y: 688 },
      },
    ],
  },
  {
    id: "mechanical.duct_radius_elbow_vanes",
    name: "Mitered / Radius Duct Elbow w/ Turning Vanes",
    discipline: "mechanical",
    category: "duct_fittings",
    description: "90° rectangular sheet metal duct elbow with double-thickness airfoil turning vanes on runner rail per SMACNA Fig. 4-3.",
    standardRef: "SMACNA 4th Ed. Fig. 4-2 & Fig. 4-3 (Turning Vanes)",
    defaultScale: 12,
    widthMm: 1250,
    heightMm: 1150,
    items: [
      // Outer mitered 90° elbow perimeter (400 mm wide duct)
      {
        id: "outer-wall",
        kind: "polyline",
        points: [{ x: 0, y: 400 }, { x: 850, y: 400 }, { x: 850, y: 1050 }],
        lineStyle: { weight: "wide" },
      },
      // Inner 90° corner wall
      {
        id: "inner-wall",
        kind: "polyline",
        points: [{ x: 0, y: 0 }, { x: 450, y: 0 }, { x: 450, y: 1050 }],
        lineStyle: { weight: "wide" },
      },
      // Centerline path through 90° turn
      {
        id: "cl-path",
        kind: "polyline",
        points: [{ x: -30, y: 200 }, { x: 650, y: 200 }, { x: 650, y: 1080 }],
        lineStyle: { weight: "thin", pattern: "center" },
      },
      // Double-thickness turning vanes component spanning the 400x400 miter zone
      {
        id: "vanes",
        kind: "component",
        at: { x: 450, y: 0 },
        component: { symbolId: "mechanical.turning_vanes", widthMm: 400, heightMm: 400 },
      },
      // Transverse duct joints upstream and downstream of elbow
      { id: "joint-in", kind: "line", points: [{ x: 350, y: 0 }, { x: 350, y: 400 }], lineStyle: { weight: "thin", pattern: "dashed" } },
      { id: "joint-out", kind: "line", points: [{ x: 450, y: 500 }, { x: 850, y: 500 }], lineStyle: { weight: "thin", pattern: "dashed" } },
      // Flow arrows entering and leaving elbow
      {
        id: "arrow-in",
        kind: "component",
        at: { x: 90, y: 160 },
        component: { symbolId: "flow_arrow", widthMm: 160, heightMm: 75 },
      },
      {
        id: "arrow-out",
        kind: "component",
        at: { x: 690, y: 640 },
        component: { symbolId: "flow_arrow", widthMm: 160, heightMm: 75, rotationDeg: 90 },
      },
      // Engineering callout notes
      {
        id: "note-vanes",
        kind: "text_note",
        at: { x: 910, y: 310 },
        width: 55,
        text: "DOUBLE-WALL AIRFOIL TURNING VANES ON RUNNER RAILS PER SMACNA FIG. 4-3",
        leader: { x: 720, y: 180 },
      },
      {
        id: "note-seal",
        kind: "text_note",
        at: { x: 40, y: 820 },
        width: 55,
        text: "TDC / TDF FLANGE OR SLIP & DRIVE JOINT; SEAL CLASS A",
        leader: { x: 450, y: 500 },
      },
    ],
  },
  {
    id: "mechanical.duct_trapeze_hanger",
    name: "Rectangular Duct Trapeze Hanger w/ Concrete Anchors",
    discipline: "mechanical",
    category: "hangers_supports",
    description: "Cross-section of insulated rectangular sheet metal duct supported on galvanized strut trapeze channel with 3/8\" threaded rods and concrete slab expansion anchors.",
    standardRef: "SMACNA 4th Ed. Fig. 5-4 & Table 5-1 (Trapeze Hangers)",
    defaultScale: 8,
    widthMm: 1200,
    heightMm: 1050,
    items: [
      // Structural concrete slab overhead (y = 850..1020)
      {
        id: "slab",
        kind: "region",
        points: [{ x: 0, y: 850 }, { x: 1000, y: 850 }, { x: 1000, y: 1020 }, { x: 0, y: 1020 }],
        fill: { pattern: "concrete", spacingMm: 2.5 },
        lineStyle: { weight: "wide" },
      },
      // Left and right concrete expansion anchors in slab
      {
        id: "anchor-l",
        kind: "component",
        at: { x: 160, y: 840 },
        component: { symbolId: "concrete_anchor", widthMm: 45, heightMm: 120 },
      },
      {
        id: "anchor-r",
        kind: "component",
        at: { x: 795, y: 840 },
        component: { symbolId: "concrete_anchor", widthMm: 45, heightMm: 120 },
      },
      // Vertical 3/8" threaded hanger rods from slab soffit down to trapeze channel
      {
        id: "rod-l",
        kind: "component",
        at: { x: 182.5, y: 200 },
        component: { symbolId: "threaded_rod", widthMm: 650, heightMm: 14, rotationDeg: 90 },
      },
      {
        id: "rod-r",
        kind: "component",
        at: { x: 817.5, y: 200 },
        component: { symbolId: "threaded_rod", widthMm: 650, heightMm: 14, rotationDeg: 90 },
      },
      // Trapeze hanger assembly (galvanized strut channel + locknuts)
      {
        id: "trapeze",
        kind: "component",
        at: { x: 120, y: 130 },
        component: { symbolId: "trapeze_hanger", widthMm: 760, heightMm: 420 },
      },
      // Rectangular duct cut section resting on rigid insulation saddle over strut
      {
        id: "duct-cut",
        kind: "component",
        at: { x: 240, y: 240 },
        component: { symbolId: "duct_rect_section", widthMm: 520, heightMm: 300 },
      },
      // External rigid insulation wrap around duct perimeter (bottom saddle)
      {
        id: "insul-saddle",
        kind: "region",
        points: [{ x: 220, y: 185 }, { x: 780, y: 185 }, { x: 780, y: 240 }, { x: 220, y: 240 }],
        fill: { pattern: "insulation_rigid", spacingMm: 2.5 },
        lineStyle: { weight: "thin" },
      },
      // Engineering callout notes
      {
        id: "note-anchor",
        kind: "text_note",
        at: { x: 1040, y: 980 },
        width: 52,
        text: "UL-LISTED CONCRETE EXPANSION ANCHOR IN SLAB",
        leader: { x: 818, y: 890 },
      },
      {
        id: "note-rod",
        kind: "text_note",
        at: { x: 1040, y: 640 },
        width: 54,
        text: "3/8\" MIN. GALV. THREADED ROD AT 8'-0\" O.C. MAX. PER SMACNA TABLE 5-1",
        leader: { x: 818, y: 560 },
      },
      {
        id: "note-strut",
        kind: "text_note",
        at: { x: 1040, y: 260 },
        width: 54,
        text: "1-5/8\" X 1-5/8\" 12 GA. GALV. STRUT W/ DOUBLE NUTS & RIGID INSUL. SADDLE",
        leader: { x: 780, y: 165 },
      },
    ],
  },
  {
    id: "mechanical.pipe_clevis_hanger_insulated",
    name: "Insulated Hydronic Pipe Clevis Hanger w/ Shield",
    discipline: "mechanical",
    category: "hangers_supports",
    description: "Cross-section of insulated hydronic chilled/hot water pipe supported in an MSS SP-58 Type 1 clevis hanger with high-density insulation insert and 180° galvanized protection shield.",
    standardRef: "MSS SP-58 Type 1 / ASHRAE 90.1 Sec. 6.4.4.1",
    defaultScale: 6,
    widthMm: 950,
    heightMm: 980,
    items: [
      // Concrete deck slab overhead (y = 780..930)
      {
        id: "slab",
        kind: "region",
        points: [{ x: 0, y: 780 }, { x: 700, y: 780 }, { x: 700, y: 930 }, { x: 0, y: 930 }],
        fill: { pattern: "concrete", spacingMm: 2.5 },
        lineStyle: { weight: "wide" },
      },
      // Concrete anchor centered at x = 350
      {
        id: "anchor",
        kind: "component",
        at: { x: 325, y: 770 },
        component: { symbolId: "concrete_anchor", widthMm: 50, heightMm: 120 },
      },
      // Center vertical hanger rod down to clevis yoke
      {
        id: "hanger-rod",
        kind: "component",
        at: { x: 350, y: 470 },
        component: { symbolId: "threaded_rod", widthMm: 310, heightMm: 14, rotationDeg: 90 },
      },
      // Clevis hanger upper yoke & crossbolt
      {
        id: "clevis-yoke",
        kind: "polyline",
        points: [{ x: 230, y: 310 }, { x: 260, y: 440 }, { x: 350, y: 470 }, { x: 440, y: 440 }, { x: 470, y: 310 }],
        lineStyle: { weight: "wide" },
      },
      { id: "clevis-bolt", kind: "line", points: [{ x: 235, y: 410 }, { x: 465, y: 410 }], lineStyle: { weight: "medium" } },
      // Clevis lower strap cradling the 180° galvanized shield around pipe insulation
      {
        id: "clevis-cradle",
        kind: "arc",
        points: [{ x: 350, y: 270 }, { x: 230, y: 270 }, { x: 470, y: 270 }],
        ccw: true,
        lineStyle: { weight: "wide" },
      },
      { id: "clevis-leg-l", kind: "line", points: [{ x: 230, y: 270 }, { x: 230, y: 310 }], lineStyle: { weight: "wide" } },
      { id: "clevis-leg-r", kind: "line", points: [{ x: 470, y: 270 }, { x: 470, y: 310 }], lineStyle: { weight: "wide" } },
      // 180° galvanized steel protection shield (18 ga.) at bottom half of insulation
      {
        id: "shield-arc",
        kind: "arc",
        points: [{ x: 350, y: 270 }, { x: 242, y: 270 }, { x: 458, y: 270 }],
        ccw: true,
        lineStyle: { weight: "heavy" },
      },
      // Insulated pipe cut section centered at (350, 270), OD w/ insulation = 200 mm
      {
        id: "pipe-insul",
        kind: "component",
        at: { x: 250, y: 170 },
        component: { symbolId: "pipe_section_insulated", widthMm: 200, heightMm: 200 },
      },
      // Centerline crosshairs on pipe
      { id: "cl-v", kind: "line", points: [{ x: 350, y: 110 }, { x: 350, y: 495 }], lineStyle: { weight: "thin", pattern: "center" } },
      { id: "cl-h", kind: "line", points: [{ x: 185, y: 270 }, { x: 515, y: 270 }], lineStyle: { weight: "thin", pattern: "center" } },
      // Engineering callout notes
      {
        id: "note-clevis",
        kind: "text_note",
        at: { x: 570, y: 630 },
        width: 54,
        text: "MSS SP-58 TYPE 1 CLEVIS HANGER W/ THREADED ROD & LOCKNUT",
        leader: { x: 430, y: 445 },
      },
      {
        id: "note-insul",
        kind: "text_note",
        at: { x: 570, y: 400 },
        width: 54,
        text: "CONTINUOUS VAPOR BARRIER & HIGH-DENSITY CALCIUM SILICATE INSERT",
        leader: { x: 435, y: 320 },
      },
      {
        id: "note-shield",
        kind: "text_note",
        at: { x: 570, y: 170 },
        width: 54,
        text: "180° 18 GA. GALV. PROTECTION SHIELD (12\" LONG MIN.)",
        leader: { x: 430, y: 195 },
      },
    ],
  },
];
