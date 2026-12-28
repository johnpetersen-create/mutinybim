import type { VisualAssetDef } from "@permitzip/bim-kernel";
import {
  ProceduralMeshBuilder,
  SHOWCASE_CONF_TABLE_VISUAL,
  SHOWCASE_LOUNGE_ARMCHAIR_VISUAL,
  glbBytesToDataUri,
  hexToLinearRgba,
  type GlbPbrMaterial,
  type Vec2,
  type Vec3,
} from "./seed/showcase-visual-assets";

/**
 * First-party curated visual asset catalog (`kernel.visual_asset` v1) spanning
 * Electrical, Mechanical, Plumbing, Architecture, and Civil/Site domains.
 *
 * Every asset is synthesized with the pure-TypeScript glTF 2.0 binary (`.glb`)
 * builder in kernel millimetres (right-handed Z-up, floor/mount at `z = 0`),
 * serialized into a base64 `data:model/gltf-binary;base64,...` URI with zero
 * `three` or DOM dependencies.
 */
export const CURATED_VISUAL_ASSET_ID = {
  // Electrical (5)
  cableTrayLadder: "electrical.cable_tray_ladder",
  conduitTrapezeRack: "electrical.conduit_trapeze_rack",
  switchgearCabinet: "electrical.switchgear_cabinet",
  linearPendantLed: "electrical.linear_pendant_led",
  highBayLed: "electrical.high_bay_led",
  // Mechanical (3)
  rooftopAhu: "mechanical.rooftop_ahu",
  vavTerminalBox: "mechanical.vav_terminal_box",
  ceilingDiffuser: "mechanical.ceiling_diffuser",
  // Plumbing (2)
  commercialWaterHeater: "plumbing.commercial_water_heater",
  inlinePump: "plumbing.inline_pump",
  // Architecture (3)
  loungeArmchair: "architecture.lounge_armchair",
  conferenceTable: "architecture.conference_table",
  taskWorkstation: "architecture.task_workstation",
  // Civil / Site (5)
  deciduousTree: "civil.deciduous_tree",
  palmTree: "civil.palm_tree",
  evergreenCypress: "civil.evergreen_cypress",
  snowyPine: "civil.snowy_pine",
  architecturalBollard: "civil.architectural_bollard",
} as const;

export type CuratedVisualAssetId = (typeof CURATED_VISUAL_ASSET_ID)[keyof typeof CURATED_VISUAL_ASSET_ID];

// =============================================================================
// 1. Shared Curated glTF 2.0 PBR Material Palette (Linear Factors)
// =============================================================================

const MAT_ALUMINUM_EXTRUDED: GlbPbrMaterial = {
  name: "aluminum_extruded_6063",
  baseColorFactor: hexToLinearRgba("#cdd4dc"),
  metallicFactor: 0.86,
  roughnessFactor: 0.3,
};

const MAT_GALVANIZED_STEEL: GlbPbrMaterial = {
  name: "steel_galvanized_g90",
  baseColorFactor: hexToLinearRgba("#bfc7cf"),
  metallicFactor: 0.84,
  roughnessFactor: 0.32,
};

const MAT_EMT_ZINC: GlbPbrMaterial = {
  name: "steel_emt_zinc",
  baseColorFactor: hexToLinearRgba("#c8d0d8"),
  metallicFactor: 0.88,
  roughnessFactor: 0.24,
};

const MAT_STAINLESS_304: GlbPbrMaterial = {
  name: "steel_stainless_304",
  baseColorFactor: hexToLinearRgba("#d4dce4"),
  metallicFactor: 0.92,
  roughnessFactor: 0.22,
};

const MAT_SWITCHGEAR_ANSI61: GlbPbrMaterial = {
  name: "enamel_switchgear_ansi61",
  baseColorFactor: hexToLinearRgba("#828b92"),
  metallicFactor: 0.26,
  roughnessFactor: 0.38,
};

const MAT_AHU_ENAMEL: GlbPbrMaterial = {
  name: "enamel_ahu_casing",
  baseColorFactor: hexToLinearRgba("#bcc3ca"),
  metallicFactor: 0.28,
  roughnessFactor: 0.38,
};

const MAT_TANK_ENAMEL_BLUE: GlbPbrMaterial = {
  name: "enamel_tank_commercial_blue",
  baseColorFactor: hexToLinearRgba("#355c7d"),
  metallicFactor: 0.26,
  roughnessFactor: 0.34,
};

const MAT_CAST_IRON: GlbPbrMaterial = {
  name: "iron_cast_industrial",
  baseColorFactor: hexToLinearRgba("#34383c"),
  metallicFactor: 0.52,
  roughnessFactor: 0.68,
};

const MAT_PUMP_MOTOR_BLUE: GlbPbrMaterial = {
  name: "enamel_motor_industrial_blue",
  baseColorFactor: hexToLinearRgba("#2c4f73"),
  metallicFactor: 0.34,
  roughnessFactor: 0.36,
};

const MAT_DARK_STEEL: GlbPbrMaterial = {
  name: "steel_dark_matte",
  baseColorFactor: hexToLinearRgba("#272b30"),
  metallicFactor: 0.82,
  roughnessFactor: 0.42,
};

const MAT_DARK_BRONZE: GlbPbrMaterial = {
  name: "bronze_architectural_dark",
  baseColorFactor: hexToLinearRgba("#342c26"),
  metallicFactor: 0.78,
  roughnessFactor: 0.34,
};

const MAT_COPPER: GlbPbrMaterial = {
  name: "copper_type_l",
  baseColorFactor: hexToLinearRgba("#b87344"),
  metallicFactor: 0.92,
  roughnessFactor: 0.24,
};

const MAT_BRASS: GlbPbrMaterial = {
  name: "brass_cast_satin",
  baseColorFactor: hexToLinearRgba("#bd9647"),
  metallicFactor: 0.88,
  roughnessFactor: 0.28,
};

const MAT_POWDER_WHITE: GlbPbrMaterial = {
  name: "powder_coat_white",
  baseColorFactor: hexToLinearRgba("#f0f1ed"),
  metallicFactor: 0.14,
  roughnessFactor: 0.3,
};

const MAT_LED_WARM: GlbPbrMaterial = {
  name: "led_diffuser_warm_3500k",
  baseColorFactor: hexToLinearRgba("#fff9ed"),
  metallicFactor: 0,
  roughnessFactor: 0.18,
  emissiveFactor: [0.95, 0.9, 0.76],
};

const MAT_LED_COOL: GlbPbrMaterial = {
  name: "led_array_cool_4500k",
  baseColorFactor: hexToLinearRgba("#f4f8ff"),
  metallicFactor: 0,
  roughnessFactor: 0.16,
  emissiveFactor: [0.88, 0.94, 1.0],
};

const MAT_STATUS_GREEN: GlbPbrMaterial = {
  name: "indicator_status_green",
  baseColorFactor: hexToLinearRgba("#1e3d28"),
  metallicFactor: 0.1,
  roughnessFactor: 0.25,
  emissiveFactor: [0.12, 0.78, 0.3],
};

const MAT_STATUS_AMBER: GlbPbrMaterial = {
  name: "indicator_status_amber",
  baseColorFactor: hexToLinearRgba("#4d3614"),
  metallicFactor: 0.1,
  roughnessFactor: 0.25,
  emissiveFactor: [0.85, 0.56, 0.1],
};

const MAT_DISPLAY_SCREEN: GlbPbrMaterial = {
  name: "display_monitor_glass",
  baseColorFactor: hexToLinearRgba("#1b2430"),
  metallicFactor: 0.18,
  roughnessFactor: 0.14,
  emissiveFactor: [0.06, 0.11, 0.16],
};

const MAT_CONCRETE_PAD: GlbPbrMaterial = {
  name: "concrete_housekeeping_pad",
  baseColorFactor: hexToLinearRgba("#b8b5ad"),
  metallicFactor: 0,
  roughnessFactor: 0.86,
};

const MAT_OAK_NATURAL: GlbPbrMaterial = {
  name: "wood_oak_natural",
  finish: "architecture.wood_oak",
  baseColorFactor: hexToLinearRgba("#c5a176"),
  metallicFactor: 0,
  roughnessFactor: 0.46,
};

const MAT_CHARCOAL_MESH: GlbPbrMaterial = {
  name: "fabric_task_mesh_charcoal",
  baseColorFactor: hexToLinearRgba("#34383e"),
  metallicFactor: 0,
  roughnessFactor: 0.88,
};

const MAT_BARK_HARDWOOD: GlbPbrMaterial = {
  name: "bark_hardwood",
  baseColorFactor: hexToLinearRgba("#5c4330"),
  metallicFactor: 0,
  roughnessFactor: 0.92,
  finish: "civil.tree_bark",
};

const MAT_BARK_PALM: GlbPbrMaterial = {
  name: "bark_palm_ringed",
  baseColorFactor: hexToLinearRgba("#7b6b58"),
  metallicFactor: 0,
  roughnessFactor: 0.88,
  finish: "civil.tree_bark",
};

const MAT_FOLIAGE_DECIDUOUS_DEEP: GlbPbrMaterial = {
  name: "foliage_deciduous_deep",
  baseColorFactor: hexToLinearRgba("#356632"),
  metallicFactor: 0,
  roughnessFactor: 0.86,
  finish: "civil.foliage_deciduous",
};

const MAT_FOLIAGE_DECIDUOUS_SUN: GlbPbrMaterial = {
  name: "foliage_deciduous_sunlit",
  baseColorFactor: hexToLinearRgba("#518742"),
  metallicFactor: 0,
  roughnessFactor: 0.82,
  finish: "civil.foliage_deciduous",
};

const MAT_FOLIAGE_PALM_DEEP: GlbPbrMaterial = {
  name: "foliage_palm_deep",
  baseColorFactor: hexToLinearRgba("#2f6e37"),
  metallicFactor: 0,
  roughnessFactor: 0.78,
  finish: "civil.foliage_palm",
};

const MAT_FOLIAGE_PALM_LIGHT: GlbPbrMaterial = {
  name: "foliage_palm_light",
  baseColorFactor: hexToLinearRgba("#4d8c46"),
  metallicFactor: 0,
  roughnessFactor: 0.74,
  finish: "civil.foliage_palm",
};

const MAT_FOLIAGE_EVERGREEN_DEEP: GlbPbrMaterial = {
  name: "foliage_evergreen_deep",
  baseColorFactor: hexToLinearRgba("#204930"),
  metallicFactor: 0,
  roughnessFactor: 0.88,
  finish: "civil.foliage_evergreen",
};

const MAT_FOLIAGE_EVERGREEN_PINE: GlbPbrMaterial = {
  name: "foliage_evergreen_pine",
  baseColorFactor: hexToLinearRgba("#306142"),
  metallicFactor: 0,
  roughnessFactor: 0.85,
  finish: "civil.foliage_evergreen",
};

const MAT_FOLIAGE_WINTER_PINE: GlbPbrMaterial = {
  name: "foliage_winter_pine",
  baseColorFactor: hexToLinearRgba("#36473c"),
  metallicFactor: 0,
  roughnessFactor: 0.95,
  finish: "civil.foliage_evergreen",
};

const MAT_SNOW_ON_BOUGHS: GlbPbrMaterial = {
  name: "snow_on_boughs",
  baseColorFactor: hexToLinearRgba("#cdd8e3"),
  metallicFactor: 0,
  roughnessFactor: 0.9,
  finish: "civil.foliage_evergreen_snow",
};

function buildGlbDataUri(assetName: string, populate: (m: ProceduralMeshBuilder) => void): string {
  const builder = new ProceduralMeshBuilder();
  populate(builder);
  return glbBytesToDataUri(builder.toGlb(assetName));
}

interface Joint {
  readonly at: Vec3;
  readonly radius: number;
}

/** Tapered cylinders from each joint to the next, with flat ends on the first or on all of them. */
function addJointedCylinder(m: ProceduralMeshBuilder, material: GlbPbrMaterial, joints: readonly Joint[], radialSegments: number, capped: "first_piece" | "every_piece"): void {
  let from: Joint | undefined;
  let isFirst = true;
  for (const to of joints) {
    if (from) {
      m.addTaperedCylinder(material, from.at, to.at, from.radius, to.radius, radialSegments, capped === "every_piece" || isFirst);
      isFirst = false;
    }
    from = to;
  }
}

// =============================================================================
// 2. Electrical Procedural GLB Builders (5 Assets)
// =============================================================================

/** 1. Extruded Aluminum Ladder Cable Tray Section (2400 × 610 × 620 mm with trapeze rods). */
function buildCableTrayLadderUri(): string {
  return buildGlbDataUri("electrical_cable_tray_ladder", (m) => {
    const lengthMm = 2400;
    const widthMm = 610;
    const halfW = widthMm / 2;
    const railH = 110;
    const railZ = 55;

    // Twin extruded aluminum C-channel side rails (web + top/bottom flanges)
    for (const sy of [-halfW, halfW]) {
      const inward = sy < 0 ? 1 : -1;
      m.addBox(MAT_ALUMINUM_EXTRUDED, 0, sy, railZ, lengthMm, 12, railH);
      m.addBox(MAT_ALUMINUM_EXTRUDED, 0, sy + inward * 14, railZ + railH / 2 - 6, lengthMm, 34, 12);
      m.addBox(MAT_ALUMINUM_EXTRUDED, 0, sy + inward * 14, railZ - railH / 2 + 6, lengthMm, 34, 12);
    }

    // 9 welded transverse ladder rungs at 280 mm spacing
    for (let i = -4; i <= 4; i++) {
      const rx = i * 280;
      m.addBox(MAT_ALUMINUM_EXTRUDED, rx, 0, 22, 34, widthMm - 24, 24);
    }

    // End splice plates + hex fastener bosses on both ends
    for (const endX of [-lengthMm / 2 + 60, lengthMm / 2 - 60]) {
      for (const sy of [-halfW - 10, halfW + 10]) {
        m.addBox(MAT_GALVANIZED_STEEL, endX, sy, railZ, 120, 8, 86);
      }
    }

    // Twin galvanized trapeze unistrut crossbars + 4 threaded vertical hanger rods
    for (const hx of [-760, 760]) {
      m.addBox(MAT_GALVANIZED_STEEL, hx, 0, -24, 42, widthMm + 120, 42);
      for (const hy of [-(halfW + 40), halfW + 40]) {
        m.addTaperedCylinder(MAT_STAINLESS_304, [hx, hy, -46], [hx, hy, 560], 8, 8, 6, true);
        // Hex nut & washer below strut
        m.addLathe(
          MAT_GALVANIZED_STEEL,
          hx,
          hy,
          -56,
          [
            [18, 0],
            [18, 12],
          ],
          { radialSegments: 6 },
        );
      }
    }
  });
}

/** 2. Multi-Conduit Trapeze Hanger Rack (1800 × 720 × 650 mm). */
function buildConduitTrapezeRackUri(): string {
  return buildGlbDataUri("electrical_conduit_trapeze_rack", (m) => {
    const runLen = 1800;
    const rackWidth = 720;

    // Two galvanized double-channel unistrut trapeze crossbars + 4 threaded rods
    for (const hx of [-560, 560]) {
      m.addBox(MAT_GALVANIZED_STEEL, hx, 0, 22, 44, rackWidth, 44);
      for (const hy of [-rackWidth / 2 + 34, rackWidth / 2 - 34]) {
        m.addTaperedCylinder(MAT_STAINLESS_304, [hx, hy, -12], [hx, hy, 640], 8, 8, 6, true);
        m.addBox(MAT_GALVANIZED_STEEL, hx, hy, -6, 26, 26, 12);
      }
    }

    // 5 parallel EMT & RMC conduits of stepped trade sizes with couplings & strut clamps
    const conduits: ReadonlyArray<{ readonly y: number; readonly r: number; readonly mat: GlbPbrMaterial }> = [
      { y: -230, r: 34, mat: MAT_GALVANIZED_STEEL },
      { y: -115, r: 28, mat: MAT_GALVANIZED_STEEL },
      { y: 0, r: 24, mat: MAT_EMT_ZINC },
      { y: 110, r: 20, mat: MAT_EMT_ZINC },
      { y: 210, r: 16, mat: MAT_EMT_ZINC },
    ];

    for (const c of conduits) {
      const cz = 44 + c.r;
      m.addTaperedCylinder(c.mat, [-runLen / 2, c.y, cz], [runLen / 2, c.y, cz], c.r, c.r, 10, true);
      // Set-screw coupling near center
      m.addTaperedCylinder(MAT_STAINLESS_304, [-32, c.y, cz], [32, c.y, cz], c.r + 4.5, c.r + 4.5, 10, true);
      // Strut clamps at both trapeze supports
      for (const hx of [-560, 560]) {
        m.addTaperedCylinder(MAT_DARK_STEEL, [hx - 14, c.y, cz], [hx + 14, c.y, cz], c.r + 5, c.r + 5, 8, true);
      }
    }
  });
}

/** 3. Commercial Low-Voltage Switchgear Cabinet (1800 × 960 × 2280 mm). */
function buildSwitchgearCabinetUri(): string {
  return buildGlbDataUri("electrical_switchgear_cabinet", (m) => {
    // Concrete housekeeping pad (z = 0..100 mm)
    m.addChamferedBox(MAT_CONCRETE_PAD, 0, 0, 50, 1800, 960, 100, 10, 1);

    // Main ANSI 61 steel enclosure (z = 100..2180 mm)
    m.addChamferedBox(MAT_SWITCHGEAR_ANSI61, 0, 0, 1140, 1680, 860, 2080, 8, 1);

    // 2 vertical section divider grooves + 4 compartment front door panels (+Y front)
    for (const dx of [-420, 420]) {
      // Upper & lower breaker compartment doors
      m.addBox(MAT_SWITCHGEAR_ANSI61, dx, 434, 1580, 780, 14, 960);
      m.addBox(MAT_SWITCHGEAR_ANSI61, dx, 434, 620, 780, 14, 880);

      // Louvered intake vents near base of each section
      for (let v = 0; v < 4; v++) {
        m.addBox(MAT_DARK_STEEL, dx, 444, 290 + v * 36, 560, 10, 14);
      }

      // Main draw-out circuit breaker rotary operating handles & lock escutcheons
      m.addBox(MAT_DARK_STEEL, dx + 260, 448, 1340, 66, 24, 150);
      m.addBox(MAT_DARK_STEEL, dx + 260, 468, 1360, 26, 36, 90);
      m.addBox(MAT_DARK_STEEL, dx + 260, 448, 720, 66, 24, 130);
      m.addBox(MAT_DARK_STEEL, dx + 260, 468, 735, 26, 36, 80);
    }

    // Digital power quality meter & status LEDs on left upper metering door
    m.addBox(MAT_DARK_STEEL, -460, 446, 1780, 260, 16, 180);
    m.addBox(MAT_DISPLAY_SCREEN, -460, 455, 1780, 224, 6, 142);
    m.addBox(MAT_STATUS_GREEN, -250, 450, 1825, 28, 14, 28);
    m.addBox(MAT_STATUS_AMBER, -250, 450, 1775, 28, 14, 28);
    m.addBox(MAT_STATUS_GREEN, -250, 450, 1725, 28, 14, 28);

    // Top busway transition shroud + copper busbar phase risers (z = 2180..2280 mm)
    m.addBox(MAT_DARK_STEEL, 0, -40, 2225, 920, 420, 90);
    for (const bx of [-220, -75, 75, 220]) {
      m.addBox(MAT_COPPER, bx, -40, 2268, 42, 160, 24);
    }
  });
}

/** 4. Architectural Linear Suspended LED Pendant (2438 × 90 × 860 mm). */
function buildLinearPendantLedUri(): string {
  return buildGlbDataUri("electrical_linear_pendant_led", (m) => {
    const lengthMm = 2438;
    const widthMm = 76;
    const housingH = 84;

    // Extruded chamfered satin-white luminaire housing (z = 6..90 mm)
    m.addChamferedBox(MAT_POWDER_WHITE, 0, 0, 48, lengthMm, widthMm, housingH, 6, 1);

    // Machined aluminum end caps
    for (const ex of [-lengthMm / 2 - 4, lengthMm / 2 + 4]) {
      m.addBox(MAT_ALUMINUM_EXTRUDED, ex, 0, 48, 8, widthMm + 4, housingH + 4);
    }

    // Continuous warm-white glowing opal acrylic diffuser lens along bottom face (z = 0..10 mm)
    m.addBox(MAT_LED_WARM, 0, 0, 5, lengthMm - 18, widthMm - 16, 10);
    // Subtle indirect uplight diffuser strip along top slot
    m.addBox(MAT_LED_WARM, 0, 0, 91, lengthMm - 60, widthMm - 34, 4);

    // Twin aircraft suspension cables, cable grippers & ceiling canopies (z = 90..860 mm)
    for (const sx of [-980, 980]) {
      m.addTaperedCylinder(MAT_STAINLESS_304, [sx, 0, 90], [sx, 0, 118], 10, 7, 8, true);
      m.addTaperedCylinder(MAT_STAINLESS_304, [sx, 0, 118], [sx, 0, 842], 2.5, 2.5, 6, false);
      m.addLathe(
        MAT_POWDER_WHITE,
        sx,
        0,
        838,
        [
          [42, 0],
          [44, 10],
          [44, 22],
        ],
        { radialSegments: 14 },
      );
    }

    // Center white power canopy + braided power feed cord
    m.addTaperedCylinder(MAT_POWDER_WHITE, [-740, 0, 90], [-740, 0, 840], 4.5, 4.5, 6, false);
    m.addLathe(
      MAT_POWDER_WHITE,
      -740,
      0,
      834,
      [
        [56, 0],
        [58, 12],
        [58, 26],
      ],
      { radialSegments: 14 },
    );
  });
}

/** 5. Industrial High-Bay LED Luminaire (420 × 420 × 320 mm). */
function buildHighBayLedUri(): string {
  return buildGlbDataUri("electrical_high_bay_led", (m) => {
    // Spun aluminum optical bezel ring & downward flared reflector rim (z = 0..76 mm)
    const rimProfile: readonly Vec2[] = [
      [196, 0],
      [210, 14],
      [204, 62],
      [182, 76],
    ];
    m.addLathe(MAT_DARK_STEEL, 0, 0, 0, rimProfile, { radialSegments: 22, capBottom: false });

    // Glowing cool-white high-lumen optical lens disc (z = 6..24 mm)
    const lensProfile: readonly Vec2[] = [
      [182, 0],
      [186, 12],
      [172, 18],
    ];
    m.addLathe(MAT_LED_COOL, 0, 0, 6, lensProfile, { radialSegments: 20 });

    // Finned die-cast aluminum radial heatsink dome (fluted lathe, z = 72..176 mm)
    const heatsinkProfile: readonly Vec2[] = [
      [182, 0],
      [178, 36],
      [152, 76],
      [112, 104],
    ];
    m.addLathe(MAT_DARK_STEEL, 0, 0, 72, heatsinkProfile, {
      radialSegments: 24,
      fluteCount: 24,
      fluteDepthMm: 9,
    });

    // Top cylindrical LED driver enclosure (z = 174..252 mm)
    const driverProfile: readonly Vec2[] = [
      [96, 0],
      [98, 12],
      [96, 68],
      [82, 78],
    ];
    m.addLathe(MAT_DARK_STEEL, 0, 0, 174, driverProfile, { radialSegments: 16 });

    // Forged suspension collar & hanging ring stem (z = 250..320 mm)
    m.addTaperedCylinder(MAT_GALVANIZED_STEEL, [0, 0, 250], [0, 0, 286], 18, 14, 8, true);
    m.addLathe(
      MAT_GALVANIZED_STEEL,
      0,
      0,
      284,
      [
        [24, 0],
        [32, 18],
        [22, 36],
      ],
      { radialSegments: 12 },
    );
  });
}

// =============================================================================
// 3. Mechanical Procedural GLB Builders (3 Assets)
// =============================================================================

/** 6. Packaged Commercial Rooftop Air Handling Unit (RTU/AHU, 3600 × 2100 × 1820 mm). */
function buildRooftopAhuUri(): string {
  return buildGlbDataUri("mechanical_rooftop_ahu", (m) => {
    // Structural galvanized steel roof curb (z = 0..320 mm)
    m.addBox(MAT_GALVANIZED_STEEL, 0, 0, 160, 3440, 1940, 320);

    // Insulated double-wall factory enamel main casing (z = 320..1640 mm)
    m.addChamferedBox(MAT_AHU_ENAMEL, 0, 0, 980, 3600, 2100, 1320, 14, 1);

    // Standing-seam structural vertical cabinet pilasters on +Y & -Y elevations
    for (const px of [-1200, -400, 400, 1200]) {
      m.addBox(MAT_GALVANIZED_STEEL, px, 1054, 980, 28, 16, 1280);
      m.addBox(MAT_GALVANIZED_STEEL, px, -1054, 980, 28, 16, 1280);
    }

    // 3 hinged service access doors along front (+Y) with dark steel latches
    for (const dx of [-800, 0, 800]) {
      m.addBox(MAT_AHU_ENAMEL, dx, 1058, 960, 680, 16, 1120);
      m.addBox(MAT_DARK_STEEL, dx + 275, 1072, 960, 28, 22, 130);
    }

    // Outdoor-air intake weather hood & angled louver blades on west (-X) end
    m.addBox(MAT_GALVANIZED_STEEL, -1870, 0, 1080, 160, 1460, 780);
    for (let l = 0; l < 6; l++) {
      m.addBox(MAT_DARK_STEEL, -1950, 0, 790 + l * 105, 30, 1380, 32);
    }

    // Twin top condenser fan cowls & protective shrouds (z = 1640..1820 mm)
    const shroudProfile: readonly Vec2[] = [
      [410, 0],
      [410, 130],
      [375, 180],
    ];
    for (const fx of [740, 1520]) {
      m.addLathe(MAT_DARK_STEEL, fx - 260, 0, 1638, shroudProfile, { radialSegments: 18, capTop: false });
      m.addLathe(
        MAT_GALVANIZED_STEEL,
        fx - 260,
        0,
        1710,
        [
          [370, 0],
          [370, 16],
        ],
        { radialSegments: 16 },
      );
    }

    // Side-mounted NEMA 3R electrical disconnect box on east (+X) end
    m.addBox(MAT_SWITCHGEAR_ANSI61, 1850, 640, 920, 110, 320, 420);
    m.addBox(MAT_DARK_STEEL, 1910, 740, 960, 24, 34, 110);
  });
}

/** 7. Single-Duct VAV Terminal Box with Reheat Coil (1160 × 760 × 440 mm). */
function buildVavTerminalBoxUri(): string {
  return buildGlbDataUri("mechanical_vav_terminal_box", (m) => {
    // Main insulated galvanized sheet-metal casing (z = 20..380 mm)
    m.addChamferedBox(MAT_GALVANIZED_STEEL, 0, 0, 200, 660, 520, 360, 6, 1);

    // Upstream round inlet collar & damper flow sensor cross (-X side)
    m.addTaperedCylinder(MAT_GALVANIZED_STEEL, [-520, 0, 200], [-330, 0, 200], 130, 130, 16, true);
    m.addTaperedCylinder(MAT_DARK_STEEL, [-525, 0, 200], [-505, 0, 200], 140, 140, 16, true);

    // Downstream rectangular discharge flange & 2-row hydronic reheat coil casing (+X side)
    m.addBox(MAT_GALVANIZED_STEEL, 415, 0, 200, 170, 540, 380);
    m.addBox(MAT_ALUMINUM_EXTRUDED, 505, 0, 200, 22, 576, 416);

    // Copper hydronic supply & return coil stub-outs + brass isolation ball valves (+Y side)
    for (const cz of [130, 270]) {
      m.addTaperedCylinder(MAT_COPPER, [415, 270, cz], [415, 380, cz], 16, 16, 10, true);
      m.addTaperedCylinder(MAT_BRASS, [415, 330, cz], [415, 368, cz], 22, 22, 8, true);
    }

    // Side-mounted DDC controls enclosure & damper actuator (+Y side)
    m.addBox(MAT_SWITCHGEAR_ANSI61, -60, 310, 200, 320, 100, 260);
    m.addBox(MAT_DARK_STEEL, -250, 295, 200, 90, 72, 130);
    m.addBox(MAT_STATUS_GREEN, 55, 362, 265, 22, 6, 22);

    // 4 top corner hanger brackets
    for (const bx of [-280, 280]) {
      for (const by of [-230, 230]) {
        m.addBox(MAT_DARK_STEEL, bx, by, 404, 48, 36, 48);
      }
    }
  });
}

/** 8. Architectural 4-Way Louvered Ceiling Supply Diffuser (610 × 610 × 210 mm). */
function buildCeilingDiffuserUri(): string {
  return buildGlbDataUri("mechanical_ceiling_diffuser", (m) => {
    // 24" × 24" powder-coat white outer lay-in frame (z = 0..24 mm)
    m.addChamferedBox(MAT_POWDER_WHITE, 0, 0, 12, 610, 610, 24, 4, 1);

    // 3 concentric stepped 4-way louver frames descending slightly for shadow depth
    const rings: ReadonlyArray<{ readonly size: number; readonly z: number; readonly h: number }> = [
      { size: 510, z: 22, h: 24 },
      { size: 375, z: 16, h: 24 },
      { size: 240, z: 10, h: 24 },
    ];
    for (const r of rings) {
      const half = r.size / 2;
      const bar = 28;
      m.addBox(MAT_POWDER_WHITE, 0, half - bar / 2, r.z, r.size, bar, r.h);
      m.addBox(MAT_POWDER_WHITE, 0, -half + bar / 2, r.z, r.size, bar, r.h);
      m.addBox(MAT_POWDER_WHITE, half - bar / 2, 0, r.z, bar, r.size - bar * 2, r.h);
      m.addBox(MAT_POWDER_WHITE, -half + bar / 2, 0, r.z, bar, r.size - bar * 2, r.h);
    }

    // Central recessed aerodynamic air deflection plaque
    m.addChamferedBox(MAT_POWDER_WHITE, 0, 0, 6, 135, 135, 14, 4, 1);

    // Galvanized top plenum transition box + round duct neck collar (z = 24..210 mm)
    m.addBox(MAT_GALVANIZED_STEEL, 0, 0, 74, 460, 460, 100);
    m.addTaperedCylinder(MAT_GALVANIZED_STEEL, [0, 0, 124], [0, 0, 210], 128, 128, 18, true);
  });
}

// =============================================================================
// 4. Plumbing Procedural GLB Builders (2 Assets)
// =============================================================================

/** 9. Commercial Condensing Storage Water Heater (760 × 840 × 1920 mm). */
function buildCommercialWaterHeaterUri(): string {
  return buildGlbDataUri("plumbing_commercial_water_heater", (m) => {
    // Dark steel circular floor base skirt (z = 0..70 mm)
    m.addLathe(
      MAT_DARK_STEEL,
      0,
      0,
      0,
      [
        [375, 0],
        [375, 70],
      ],
      { radialSegments: 22 },
    );

    // Insulated enameled commercial steel tank shell with domed crown (z = 70..1680 mm)
    const tankProfile: readonly Vec2[] = [
      [368, 0],
      [372, 18],
      [372, 1520],
      [352, 1575],
      [295, 1610],
    ];
    m.addLathe(MAT_TANK_ENAMEL_BLUE, 0, 0, 70, tankProfile, { radialSegments: 24 });

    // Top brushed stainless service deck collar
    m.addLathe(
      MAT_STAINLESS_304,
      0,
      0,
      1660,
      [
        [305, 0],
        [305, 24],
      ],
      { radialSegments: 20 },
    );

    // Top stainless flue exhaust & PVC combustion air intake risers (z = 1680..1920 mm)
    m.addTaperedCylinder(MAT_STAINLESS_304, [-110, -45, 1680], [-110, -45, 1920], 54, 54, 14, true);
    m.addTaperedCylinder(MAT_POWDER_WHITE, [110, -45, 1680], [110, -45, 1890], 46, 46, 12, true);

    // Top copper hot & cold water connection nipples with brass shutoff valves
    for (const px of [-140, 140]) {
      m.addTaperedCylinder(MAT_COPPER, [px, 125, 1675], [px, 125, 1860], 24, 24, 10, true);
      m.addTaperedCylinder(MAT_BRASS, [px, 125, 1745], [px, 125, 1795], 32, 32, 8, true);
    }

    // Side T&P relief valve (+X) & lower brass drain bibb
    m.addTaperedCylinder(MAT_BRASS, [368, 0, 1420], [430, 0, 1420], 20, 20, 8, true);
    m.addTaperedCylinder(MAT_COPPER, [425, 0, 1420], [425, 0, 260], 14, 14, 8, true);
    m.addTaperedCylinder(MAT_BRASS, [0, 368, 220], [0, 425, 220], 18, 16, 8, true);

    // Front combustion blower housing, digital controller bezel & status LED (+Y front)
    m.addChamferedBox(MAT_DARK_STEEL, 0, 378, 1340, 290, 74, 220, 8, 1);
    m.addBox(MAT_DISPLAY_SCREEN, 0, 417, 1355, 160, 8, 86);
    m.addBox(MAT_STATUS_GREEN, 102, 417, 1380, 22, 8, 22);
    m.addBox(MAT_SWITCHGEAR_ANSI61, 0, 372, 420, 340, 38, 340);
  });
}

/** 10. Commercial Inline Hydronic / Domestic Booster Pump (620 × 440 × 540 mm). */
function buildInlinePumpUri(): string {
  return buildGlbDataUri("plumbing_inline_pump", (m) => {
    // Structural steel mounting saddle baseplate (z = 0..48 mm)
    m.addChamferedBox(MAT_DARK_STEEL, 0, 0, 24, 340, 260, 48, 5, 1);

    // Cast-iron cylindrical pump volute casing (z = 48..250 mm, axis Z)
    m.addLathe(
      MAT_CAST_IRON,
      0,
      0,
      48,
      [
        [135, 0],
        [162, 35],
        [162, 148],
        [140, 182],
      ],
      { radialSegments: 20 },
    );

    // Suction (-X) & discharge (+X) inline pipe necks with bolted companion flanges
    m.addTaperedCylinder(MAT_CAST_IRON, [-290, 0, 142], [290, 0, 142], 56, 56, 14, true);
    for (const fx of [-295, 295]) {
      m.addTaperedCylinder(MAT_CAST_IRON, [fx - 14, 0, 142], [fx + 14, 0, 142], 108, 108, 14, true);
      // 4 perimeter flange bolts
      for (let k = 0; k < 4; k++) {
        const ang = (k * Math.PI) / 2 + Math.PI / 4;
        m.addTaperedCylinder(
          MAT_STAINLESS_304,
          [fx - 20, Math.cos(ang) * 86, 142 + Math.sin(ang) * 86],
          [fx + 20, Math.cos(ang) * 86, 142 + Math.sin(ang) * 86],
          10,
          10,
          6,
          true,
        );
      }
    }

    // Coupling guard column connecting volute to vertical TEFC motor (z = 225..310 mm)
    m.addLathe(
      MAT_CAST_IRON,
      0,
      0,
      225,
      [
        [105, 0],
        [92, 42],
        [106, 85],
      ],
      { radialSegments: 16 },
    );

    // Finned TEFC industrial blue electric motor barrel & top fan cowl (z = 308..540 mm)
    m.addLathe(
      MAT_PUMP_MOTOR_BLUE,
      0,
      0,
      308,
      [
        [124, 0],
        [128, 16],
        [128, 178],
        [114, 212],
        [72, 232],
      ],
      {
        radialSegments: 20,
        fluteCount: 20,
        fluteDepthMm: 8,
      },
    );

    // Side-mounted electrical conduit terminal box (+Y) + brass pressure gauge tap
    m.addChamferedBox(MAT_DARK_STEEL, 0, 152, 405, 118, 76, 126, 6, 1);
    m.addTaperedCylinder(MAT_BRASS, [165, 0, 198], [165, 0, 260], 10, 10, 8, true);
    m.addTaperedCylinder(MAT_STAINLESS_304, [165, -16, 286], [165, 16, 286], 34, 34, 12, true);
  });
}

// =============================================================================
// 5. Architecture Procedural GLB Builders (Task Workstation; Armchair & Conf Table Reuse Showcase GLBs)
// =============================================================================

/** 13. Height-Adjustable Architectural Task Workstation (1600 × 1250 × 1240 mm). */
function buildTaskWorkstationUri(): string {
  return buildGlbDataUri("architecture_task_workstation", (m) => {
    // Beveled natural oak desk slab (1600 × 760 × 32 mm at z = 716..748 mm, centered at y = +220)
    m.addChamferedBox(MAT_OAK_NATURAL, 0, 220, 732, 1600, 760, 32, 6, 1);

    // Twin motorized matte-steel T-legs, feet & under-desk steel cable tray
    for (const lx of [-660, 660]) {
      m.addChamferedBox(MAT_DARK_STEEL, lx, 220, 16, 72, 680, 32, 4, 1);
      m.addBox(MAT_DARK_STEEL, lx, 220, 230, 68, 92, 410);
      m.addBox(MAT_DARK_STEEL, lx, 220, 560, 56, 76, 310);
    }
    m.addBox(MAT_DARK_STEEL, 0, 420, 645, 1240, 140, 76);

    // Articulating monitor arm + wide slim-bezel display on rear edge of desk
    m.addTaperedCylinder(MAT_ALUMINUM_EXTRUDED, [0, 540, 748], [0, 520, 1020], 18, 16, 10, true);
    m.addBox(MAT_DARK_STEEL, 0, 445, 1015, 760, 26, 420);
    m.addBox(MAT_DISPLAY_SCREEN, 0, 430, 1015, 732, 6, 392);

    // Desk mat, slim aluminum keyboard & mouse
    m.addBox(MAT_CHARCOAL_MESH, 0, 130, 750, 780, 320, 4);
    m.addBox(MAT_ALUMINUM_EXTRUDED, -55, 125, 757, 360, 118, 10);
    m.addChamferedBox(MAT_DARK_STEEL, 220, 125, 760, 62, 108, 22, 8, 1);

    // Tucked ergonomic task chair silhouette centered at y = -280
    const chairY = -280;
    // 5-star caster base
    for (let i = 0; i < 5; i++) {
      const ang = (i * 2 * Math.PI) / 5 + Math.PI / 10;
      m.addTaperedCylinder(
        MAT_DARK_STEEL,
        [0, chairY, 72],
        [Math.cos(ang) * 290, chairY + Math.sin(ang) * 290, 44],
        22,
        14,
        6,
        true,
      );
      m.addLathe(
        MAT_DARK_STEEL,
        Math.cos(ang) * 290,
        chairY + Math.sin(ang) * 290,
        0,
        [
          [24, 0],
          [26, 22],
          [24, 44],
        ],
        { radialSegments: 8 },
      );
    }
    // Pneumatic lift column
    m.addTaperedCylinder(MAT_DARK_STEEL, [0, chairY, 64], [0, chairY, 440], 26, 20, 10, true);
    // Sculpted seat cushion & contoured mesh backrest + twin armrests
    m.addRoundedCushion(MAT_CHARCOAL_MESH, 0, chairY + 18, 468, 480, 460, 64, {
      roundness: 20,
      crownMm: 8,
      bevelSteps: 1,
    });
    m.addRoundedCushion(MAT_CHARCOAL_MESH, 0, chairY - 210, 750, 450, 56, 480, {
      roundness: 18,
      crownMm: 10,
      bevelSteps: 1,
      tiltDegX: 9,
    });
    for (const ax of [-265, 265]) {
      m.addBox(MAT_DARK_STEEL, ax, chairY + 10, 565, 26, 34, 195);
      m.addChamferedBox(MAT_CHARCOAL_MESH, ax, chairY + 30, 668, 68, 240, 26, 6, 1);
    }
  });
}

// =============================================================================
// 6. Civil / Site Procedural GLB Builders (4 Assets)
// =============================================================================

/** 14. Mature Deciduous Shade Tree (4600 × 4600 × 6200 mm). */
function buildDeciduousTreeUri(): string {
  return buildGlbDataUri("civil_deciduous_tree", (m) => {
    // Flared root buttress & main tapered hardwood trunk (z = 0..2400 mm)
    m.addLathe(
      MAT_BARK_HARDWOOD,
      0,
      0,
      0,
      [
        [340, 0],
        [245, 380],
        [205, 1200],
        [175, 2350],
      ],
      { radialSegments: 10 },
    );

    // 5 primary scaffold limbs radiating into the crown
    const limbs: ReadonlyArray<readonly [Vec3, Vec3, number, number]> = [
      [[0, 0, 2150], [-980, 680, 3750], 125, 58],
      [[0, 0, 2220], [1040, 520, 3880], 122, 56],
      [[0, 0, 2180], [-740, -960, 3680], 118, 55],
      [[0, 0, 2260], [880, -820, 3920], 118, 54],
      [[0, 0, 2300], [80, 120, 4550], 130, 58],
    ];
    for (const [p0, p1, r0, r1] of limbs) {
      m.addTaperedCylinder(MAT_BARK_HARDWOOD, p0, p1, r0, r1, 7, false);
    }

    // 9 layered organic botanical foliage clusters (deep shade base + sunlit upper crown)
    m.addOrganicFoliageCluster(MAT_FOLIAGE_DECIDUOUS_DEEP, -1080, 760, 3880, 1180, 1080, 920, 1.3);
    m.addOrganicFoliageCluster(MAT_FOLIAGE_DECIDUOUS_DEEP, 1140, 620, 4020, 1160, 1060, 940, 2.7);
    m.addOrganicFoliageCluster(MAT_FOLIAGE_DECIDUOUS_DEEP, -860, -1040, 3820, 1140, 1080, 900, 4.1);
    m.addOrganicFoliageCluster(MAT_FOLIAGE_DECIDUOUS_DEEP, 980, -920, 4040, 1120, 1040, 920, 5.5);
    m.addOrganicFoliageCluster(MAT_FOLIAGE_DECIDUOUS_DEEP, 0, 0, 4120, 1260, 1220, 960, 6.9);

    m.addOrganicFoliageCluster(MAT_FOLIAGE_DECIDUOUS_SUN, -620, 480, 4920, 1060, 980, 820, 8.2);
    m.addOrganicFoliageCluster(MAT_FOLIAGE_DECIDUOUS_SUN, 680, -340, 5040, 1020, 960, 800, 9.6);
    m.addOrganicFoliageCluster(MAT_FOLIAGE_DECIDUOUS_SUN, -240, -640, 4880, 980, 920, 780, 10.9);
    m.addOrganicFoliageCluster(MAT_FOLIAGE_DECIDUOUS_SUN, 40, 90, 5360, 1140, 1080, 840, 12.4);
  });
}

/** 15. Architectural Coastal Palm Tree (3800 × 3800 × 6800 mm). */
function buildPalmTreeUri(): string {
  return buildGlbDataUri("civil_palm_tree", (m) => {
    // Gently curving ringed palm trunk built from 7 tapered segments (z = 0..5550 mm)
    const spine: readonly Joint[] = [
      { at: [0, 0, 0], radius: 245 },
      { at: [70, -40, 920], radius: 195 },
      { at: [150, -70, 1860], radius: 175 },
      { at: [210, -85, 2820], radius: 160 },
      { at: [230, -75, 3780], radius: 148 },
      { at: [215, -50, 4700], radius: 138 },
      { at: [195, -30, 5480], radius: 132 },
    ];
    addJointedCylinder(m, MAT_BARK_PALM, spine, 10, "first_piece");

    // Fibrous green crownshaft at trunk apex (z = 5420..5960 mm)
    const cx = 195;
    const cy = -30;
    m.addLathe(
      MAT_FOLIAGE_PALM_DEEP,
      cx,
      cy,
      5420,
      [
        [136, 0],
        [152, 220],
        [132, 460],
        [90, 540],
      ],
      { radialSegments: 10 },
    );

    // 10 radially arrayed arching segmented palm fronds in two staggered tiers
    const frondCount = 10;
    for (let f = 0; f < frondCount; f++) {
      const isUpper = f % 2 === 1;
      const ang = (f * 2 * Math.PI) / frondCount;
      const cosA = Math.cos(ang);
      const sinA = Math.sin(ang);
      const frondMat = isUpper ? MAT_FOLIAGE_PALM_LIGHT : MAT_FOLIAGE_PALM_DEEP;
      const zStart = isUpper ? 5920 : 5780;
      const reach = isUpper ? 1640 : 1840;
      const lift = isUpper ? 860 : 480;
      const droop = isUpper ? -120 : -640;

      const frond: readonly Joint[] = [
        { at: [cx + cosA * 70, cy + sinA * 70, zStart], radius: 56 },
        { at: [cx + cosA * (reach * 0.36), cy + sinA * (reach * 0.36), zStart + lift * 0.72], radius: 118 },
        { at: [cx + cosA * (reach * 0.72), cy + sinA * (reach * 0.72), zStart + lift * 0.45 + droop * 0.32], radius: 92 },
        { at: [cx + cosA * reach, cy + sinA * reach, zStart + droop], radius: 18 },
      ];
      addJointedCylinder(m, frondMat, frond, 5, "every_piece");
    }
  });
}

/** 16. Columnar Evergreen Cypress / Conifer Tree (2200 × 2200 × 6400 mm). */
function buildEvergreenCypressUri(): string {
  return buildGlbDataUri("civil_evergreen_cypress", (m) => {
    // Straight tapered conifer trunk (z = 0..1400 mm visible below skirt)
    m.addTaperedCylinder(MAT_BARK_HARDWOOD, [0, 0, 0], [0, 0, 2200], 175, 95, 9, true);

    // 5 overlapping fluted conifer foliage tiers tapering into an architectural spire (z = 820..6400 mm)
    const tiers: ReadonlyArray<{
      readonly zBase: number;
      readonly rBot: number;
      readonly rTop: number;
      readonly h: number;
      readonly mat: GlbPbrMaterial;
    }> = [
      { zBase: 820, rBot: 1080, rTop: 580, h: 1580, mat: MAT_FOLIAGE_EVERGREEN_DEEP },
      { zBase: 1960, rBot: 940, rTop: 480, h: 1520, mat: MAT_FOLIAGE_EVERGREEN_PINE },
      { zBase: 3060, rBot: 780, rTop: 360, h: 1440, mat: MAT_FOLIAGE_EVERGREEN_DEEP },
      { zBase: 4100, rBot: 580, rTop: 210, h: 1320, mat: MAT_FOLIAGE_EVERGREEN_PINE },
      { zBase: 5040, rBot: 360, rTop: 28, h: 1360, mat: MAT_FOLIAGE_EVERGREEN_DEEP },
    ];
    for (const t of tiers) {
      m.addLathe(
        t.mat,
        0,
        0,
        t.zBase,
        [
          [t.rBot * 0.72, 0],
          [t.rBot, t.h * 0.18],
          [t.rBot * 0.86, t.h * 0.52],
          [t.rTop, t.h],
        ],
        {
          radialSegments: 16,
          fluteCount: 8,
          fluteDepthMm: Math.round(t.rBot * 0.08),
          capBottom: true,
          capTop: true,
        },
      );
    }

    // Subtle organic conifer needle tufts around mid-crown for natural silhouette break
    m.addOrganicFoliageCluster(MAT_FOLIAGE_EVERGREEN_PINE, 420, 260, 2260, 420, 380, 460, 2.1);
    m.addOrganicFoliageCluster(MAT_FOLIAGE_EVERGREEN_DEEP, -380, -290, 2740, 390, 360, 440, 4.4);
    m.addOrganicFoliageCluster(MAT_FOLIAGE_EVERGREEN_PINE, 210, -310, 3620, 320, 300, 390, 6.7);
  });
}

/** A pine in winter: tiers of drooping boughs with snow lying on them. Light enough to plant by the hundred (9 m tall). */
function buildSnowyPineUri(): string {
  return buildGlbDataUri("civil_snowy_pine", (m) => {
    m.addTaperedCylinder(MAT_BARK_HARDWOOD, [0, 0, 0], [0, 0, 2600], 150, 90, 6, false);
    const tiers = 11;
    for (let i = 0; i < tiers; i++) {
      const up = i / (tiers - 1);
      const r = 1700 * (1 - up) ** 0.84 + 170, h = 1500 - 560 * up, z = 640 + 6980 * up ** 0.95;
      // Each tier has its own number of boughs, so no two line up.
      const boughs = 7 + (i % 3), flute = { radialSegments: boughs * 2, fluteCount: boughs, capTop: false } as const;
      m.addLathe(MAT_FOLIAGE_WINTER_PINE, 0, 0, z, [[r, 0], [r * 0.5, h * 0.52], [r * 0.09 + 10, h]], { ...flute, fluteDepthMm: r * 0.2 });
      m.addLathe(MAT_SNOW_ON_BOUGHS, 0, 0, z, [[r * 0.62, h * 0.31], [r * 0.4, h * 0.63], [r * 0.08, h * 0.98]], { ...flute, fluteDepthMm: r * 0.3, capBottom: false });
    }
  });
}

/** 17. Architectural Illuminated Site Bollard (260 × 260 × 1000 mm). */
function buildArchitecturalBollardUri(): string {
  return buildGlbDataUri("civil_architectural_bollard", (m) => {
    // Chamfered concrete footing collar (z = 0..42 mm)
    m.addLathe(
      MAT_CONCRETE_PAD,
      0,
      0,
      0,
      [
        [130, 0],
        [130, 30],
        [118, 42],
      ],
      { radialSegments: 20 },
    );

    // Dark bronze base mounting flange & extruded cylindrical shaft (z = 42..730 mm)
    m.addLathe(
      MAT_DARK_BRONZE,
      0,
      0,
      42,
      [
        [102, 0],
        [102, 22],
        [86, 36],
        [86, 688],
      ],
      { radialSegments: 20 },
    );

    // Warm-white emissive cylindrical light diffuser core (z = 728..896 mm)
    m.addLathe(
      MAT_LED_WARM,
      0,
      0,
      728,
      [
        [68, 0],
        [68, 168],
      ],
      { radialSegments: 18 },
    );

    // 4 dark bronze anti-glare horizontal optical louver rings + 3 vertical guard fins
    for (let i = 0; i < 4; i++) {
      const lz = 746 + i * 38;
      m.addLathe(
        MAT_DARK_BRONZE,
        0,
        0,
        lz,
        [
          [74, 0],
          [86, 6],
          [86, 14],
          [74, 14],
        ],
        { radialSegments: 20, capBottom: false, capTop: false },
      );
    }
    for (let k = 0; k < 3; k++) {
      const ang = (k * 2 * Math.PI) / 3;
      m.addTaperedCylinder(
        MAT_DARK_BRONZE,
        [Math.cos(ang) * 78, Math.sin(ang) * 78, 725],
        [Math.cos(ang) * 78, Math.sin(ang) * 78, 902],
        8,
        8,
        6,
        false,
      );
    }

    // Domed dark bronze architectural cap (z = 896..1000 mm)
    m.addLathe(
      MAT_DARK_BRONZE,
      0,
      0,
      896,
      [
        [88, 0],
        [92, 26],
        [82, 74],
        [44, 100],
        [12, 104],
      ],
      { radialSegments: 20 },
    );
  });
}

// =============================================================================
// 7. Curated Visual Asset Registry Catalog (18 Built-in Apache-2.0 Assets)
// =============================================================================

const CURATED_ASSET_META = {
  format: "glb" as const,
  license: "Apache-2.0",
  author: "MutinyBIM Curated",
  source: "builtin",
} as const;

/**
 * Define a curated visual asset whose procedural GLB data URI is synthesized
 * lazily on first `uri` read and cached thereafter, avoiding eager CPU/heap
 * work when `@permitzip/bim-first-party` is imported.
 */
function lazyVisualAsset(
  meta: Omit<VisualAssetDef, "uri" | "format" | "license" | "author" | "source">,
  buildUri: () => string,
): VisualAssetDef {
  let cached: string | undefined;
  const asset = {
    ...meta,
    ...CURATED_ASSET_META,
  } as VisualAssetDef;
  Object.defineProperty(asset, "uri", {
    enumerable: true,
    configurable: false,
    get(): string {
      if (cached === undefined) cached = buildUri();
      return cached;
    },
  });
  return asset;
}

export const CURATED_VISUAL_ASSETS: readonly VisualAssetDef[] = [
  // --- Electrical (5) ---
  lazyVisualAsset(
    {
      id: CURATED_VISUAL_ASSET_ID.cableTrayLadder,
      name: "Aluminum Ladder Cable Tray Section",
      domain: "electrical",
      category: "raceway",
      catalogKind: "assembly",
      description: "24-inch extruded 6063-T6 aluminum ladder cable tray with C-channel side rails, welded rungs, splice plates, and threaded-rod trapeze hangers.",
      tags: ["electrical", "cable tray", "ladder", "raceway", "aluminum", "trapeze"],
      boundsMm: { widthMm: 2400, depthMm: 730, heightMm: 620 },
      previewColor: "#cdd4dc",
      materialIds: ["electrical.cable_tray_aluminum", "electrical.rmc_conduit"],
      featured: true,
    },
    buildCableTrayLadderUri,
  ),
  lazyVisualAsset(
    {
      id: CURATED_VISUAL_ASSET_ID.conduitTrapezeRack,
      name: "Multi-Conduit Trapeze Hanger Rack",
      domain: "electrical",
      category: "raceway",
      catalogKind: "assembly",
      description: "Pre-assembled 5-conduit galvanized unistrut trapeze rack with stepped EMT and RMC raceways, strut clamps, couplings, and threaded drop rods.",
      tags: ["electrical", "conduit", "emt", "rmc", "trapeze", "rack", "unistrut"],
      boundsMm: { widthMm: 1800, depthMm: 720, heightMm: 650 },
      previewColor: "#c4ccd4",
      materialIds: ["electrical.emt_conduit", "electrical.rmc_conduit"],
      featured: false,
    },
    buildConduitTrapezeRackUri,
  ),
  lazyVisualAsset(
    {
      id: CURATED_VISUAL_ASSET_ID.switchgearCabinet,
      name: "Low-Voltage Switchgear Cabinet (ANSI 61)",
      domain: "electrical",
      category: "distribution",
      catalogKind: "item",
      description: "Two-section commercial low-voltage draw-out switchgear lineup on a concrete housekeeping pad with louvers, breaker handles, power meter, and copper bus riser.",
      tags: ["electrical", "switchgear", "distribution", "panelboard", "ansi61", "busbar"],
      boundsMm: { widthMm: 1800, depthMm: 960, heightMm: 2280 },
      previewColor: "#828b92",
      materialIds: ["electrical.switchgear_ansi61", "electrical.copper_busbar", "struct.cast_concrete"],
      featured: true,
    },
    buildSwitchgearCabinetUri,
  ),
  lazyVisualAsset(
    {
      id: CURATED_VISUAL_ASSET_ID.linearPendantLed,
      name: "Architectural Linear Suspended LED Pendant",
      domain: "electrical",
      category: "lighting",
      catalogKind: "item",
      description: "8-foot extruded architectural direct/indirect linear LED pendant with frosted opal acrylic diffuser lens, aircraft suspension cables, and ceiling canopies.",
      tags: ["electrical", "lighting", "luminaire", "linear", "pendant", "led"],
      boundsMm: { widthMm: 2446, depthMm: 116, heightMm: 860 },
      previewColor: "#eceee9",
      materialIds: ["electrical.luminaire_housing", "electrical.luminaire_diffuser"],
      featured: true,
    },
    buildLinearPendantLedUri,
  ),
  lazyVisualAsset(
    {
      id: CURATED_VISUAL_ASSET_ID.highBayLed,
      name: "Industrial High-Bay LED Luminaire",
      domain: "electrical",
      category: "lighting",
      catalogKind: "item",
      description: "Circular UFO-style industrial high-bay LED fixture with radially finned die-cast aluminum heatsink, top driver canister, hook mount, and high-output lens.",
      tags: ["electrical", "lighting", "high bay", "industrial", "warehouse", "led"],
      boundsMm: { widthMm: 420, depthMm: 420, heightMm: 320 },
      previewColor: "#363c44",
      materialIds: ["electrical.luminaire_housing", "electrical.luminaire_diffuser"],
      featured: false,
    },
    buildHighBayLedUri,
  ),

  // --- Mechanical (3) ---
  lazyVisualAsset(
    {
      id: CURATED_VISUAL_ASSET_ID.rooftopAhu,
      name: "Packaged Commercial Rooftop AHU / RTU",
      domain: "mechanical",
      category: "equipment",
      catalogKind: "assembly",
      description: "Double-wall commercial packaged rooftop air-handling unit on a galvanized roof curb with intake weather hood, hinged access doors, condenser fan shrouds, and NEMA 3R disconnect.",
      tags: ["mechanical", "hvac", "ahu", "rtu", "rooftop", "equipment"],
      boundsMm: { widthMm: 3900, depthMm: 2150, heightMm: 1820 },
      previewColor: "#bcc3ca",
      materialIds: ["mechanical.ahu_enamel", "mechanical.galvanized_duct", "electrical.switchgear_ansi61"],
      featured: true,
    },
    buildRooftopAhuUri,
  ),
  lazyVisualAsset(
    {
      id: CURATED_VISUAL_ASSET_ID.vavTerminalBox,
      name: "Single-Duct VAV Terminal Box with Reheat",
      domain: "mechanical",
      category: "equipment",
      catalogKind: "item",
      description: "Galvanized single-duct variable-air-volume terminal box with round inlet collar, DDC controls enclosure, damper actuator, and 2-row hydronic copper reheat coil.",
      tags: ["mechanical", "hvac", "vav", "terminal", "reheat", "duct"],
      boundsMm: { widthMm: 1050, depthMm: 750, heightMm: 440 },
      previewColor: "#bfc7cf",
      materialIds: ["mechanical.galvanized_duct", "plumbing_gas.copper_type_l", "plumbing_gas.brass_bronze"],
      featured: false,
    },
    buildVavTerminalBoxUri,
  ),
  lazyVisualAsset(
    {
      id: CURATED_VISUAL_ASSET_ID.ceilingDiffuser,
      name: "4-Way Architectural Ceiling Supply Diffuser",
      domain: "mechanical",
      category: "air_terminal",
      catalogKind: "item",
      description: "24×24-inch powder-coat white 4-way louvered lay-in ceiling supply diffuser with stepped deflection cones and galvanized round-neck plenum box.",
      tags: ["mechanical", "hvac", "diffuser", "air terminal", "supply", "ceiling"],
      boundsMm: { widthMm: 610, depthMm: 610, heightMm: 210 },
      previewColor: "#f2f3ef",
      materialIds: ["mechanical.diffuser_white", "mechanical.galvanized_duct"],
      featured: true,
    },
    buildCeilingDiffuserUri,
  ),

  // --- Plumbing (2) ---
  lazyVisualAsset(
    {
      id: CURATED_VISUAL_ASSET_ID.commercialWaterHeater,
      name: "Commercial Condensing Storage Water Heater",
      domain: "plumbing",
      category: "equipment",
      catalogKind: "item",
      description: "High-efficiency commercial condensing storage water heater with enameled tank jacket, stainless flue & intake risers, copper hot/cold valves, T&P relief piping, and digital controller.",
      tags: ["plumbing", "water heater", "dhw", "condensing", "tank", "equipment"],
      boundsMm: { widthMm: 860, depthMm: 850, heightMm: 1920 },
      previewColor: "#355c7d",
      materialIds: ["plumbing_gas.copper_type_l", "plumbing_gas.brass_bronze", "plumbing_gas.pvc_white"],
      featured: true,
    },
    buildCommercialWaterHeaterUri,
  ),
  lazyVisualAsset(
    {
      id: CURATED_VISUAL_ASSET_ID.inlinePump,
      name: "Commercial Inline Booster / Hydronic Pump",
      domain: "plumbing",
      category: "equipment",
      catalogKind: "item",
      description: "Vertical inline flanged cast-iron volute centrifugal pump with companion bolt flanges, coupling guard, finned TEFC motor, conduit box, and pressure gauge tap.",
      tags: ["plumbing", "hydronic", "pump", "booster", "recirculation", "equipment"],
      boundsMm: { widthMm: 620, depthMm: 440, heightMm: 540 },
      previewColor: "#2c4f73",
      materialIds: ["plumbing_gas.cast_iron_dwv", "plumbing_gas.brass_bronze"],
      featured: false,
    },
    buildInlinePumpUri,
  ),

  // --- Architecture (3) ---
  lazyVisualAsset(
    {
      id: CURATED_VISUAL_ASSET_ID.loungeArmchair,
      name: "Cognac Leather & Walnut Lounge Armchair",
      domain: "architecture",
      category: "furniture",
      catalogKind: "item",
      description: "Sculpted full-grain cognac saddle-leather lounge armchair cradled in a continuous American black walnut sled frame with brushed-brass joinery pins.",
      tags: ["architecture", "furniture", "lounge", "armchair", "leather", "walnut"],
      boundsMm: { widthMm: 780, depthMm: 840, heightMm: 790 },
      previewColor: "#8b522e",
      materialIds: ["architecture.leather_cognac", "architecture.walnut_wood", "architecture.brass_brushed"],
      featured: true,
    },
    () => SHOWCASE_LOUNGE_ARMCHAIR_VISUAL().uri,
  ),
  lazyVisualAsset(
    {
      id: CURATED_VISUAL_ASSET_ID.conferenceTable,
      name: "Boat-Shaped Walnut & Brass Conference Table",
      domain: "architecture",
      category: "furniture",
      catalogKind: "item",
      description: "10-foot boat-shaped beveled American walnut conference table on twin fluted oval brushed-brass pedestals with dark bronze structural spine and inlaid AV/power grommet.",
      tags: ["architecture", "furniture", "conference", "table", "walnut", "brass"],
      boundsMm: { widthMm: 3048, depthMm: 1219, heightMm: 762 },
      previewColor: "#5c402c",
      materialIds: ["architecture.walnut_wood", "architecture.brass_brushed", "architecture.bronze_mullion"],
      featured: true,
    },
    () => SHOWCASE_CONF_TABLE_VISUAL().uri,
  ),
  lazyVisualAsset(
    {
      id: CURATED_VISUAL_ASSET_ID.taskWorkstation,
      name: "Height-Adjustable Task Workstation",
      domain: "architecture",
      category: "furniture",
      catalogKind: "assembly",
      description: "Modern oak sit-stand workstation with matte-steel telescoping T-legs, under-desk cable tray, wide display on articulating arm, keyboard, and tucked ergonomic mesh task chair.",
      tags: ["architecture", "furniture", "desk", "workstation", "office", "chair"],
      boundsMm: { widthMm: 1600, depthMm: 1250, heightMm: 1240 },
      previewColor: "#c5a176",
      materialIds: ["architecture.wood_oak", "architecture.charcoal_metal"],
      featured: true,
    },
    buildTaskWorkstationUri,
  ),

  // --- Civil / Site (4) ---
  lazyVisualAsset(
    {
      id: CURATED_VISUAL_ASSET_ID.deciduousTree,
      name: "Mature Deciduous Shade Tree",
      domain: "civil",
      category: "vegetation",
      catalogKind: "vegetation",
      description: "Architectural deciduous street and plaza shade tree with flared hardwood root buttress, forked scaffold limbs, and layered multi-tone organic foliage clusters.",
      tags: ["civil", "site", "landscape", "tree", "deciduous", "vegetation"],
      boundsMm: { widthMm: 4600, depthMm: 4600, heightMm: 6200 },
      previewColor: "#396e35",
      materialIds: ["civil.foliage_deciduous", "civil.tree_bark"],
      featured: true,
    },
    buildDeciduousTreeUri,
  ),
  lazyVisualAsset(
    {
      id: CURATED_VISUAL_ASSET_ID.palmTree,
      name: "Architectural Coastal Palm Tree",
      domain: "civil",
      category: "vegetation",
      catalogKind: "vegetation",
      description: "Gracefully curving coastal palm with segmented ringed trunk, fibrous crownshaft, and two tiers of arching radially arrayed palm fronds.",
      tags: ["civil", "site", "landscape", "palm", "tree", "vegetation", "coastal"],
      boundsMm: { widthMm: 3800, depthMm: 3800, heightMm: 6800 },
      previewColor: "#3c7e3f",
      materialIds: ["civil.foliage_palm", "civil.tree_bark"],
      featured: false,
    },
    buildPalmTreeUri,
  ),
  lazyVisualAsset(
    {
      id: CURATED_VISUAL_ASSET_ID.evergreenCypress,
      name: "Columnar Evergreen Cypress Tree",
      domain: "civil",
      category: "vegetation",
      catalogKind: "vegetation",
      description: "Architectural columnar evergreen conifer with multi-tiered fluted foliage whorls and organic pine-needle crown clusters tapering to a slender apex.",
      tags: ["civil", "site", "landscape", "cypress", "evergreen", "conifer", "vegetation"],
      boundsMm: { widthMm: 2200, depthMm: 2200, heightMm: 6400 },
      previewColor: "#255236",
      materialIds: ["civil.foliage_evergreen", "civil.tree_bark"],
      featured: true,
    },
    buildEvergreenCypressUri,
  ),
  lazyVisualAsset(
    {
      id: CURATED_VISUAL_ASSET_ID.snowyPine,
      name: "Pine Tree with Snow",
      domain: "civil",
      category: "vegetation",
      catalogKind: "vegetation",
      description: "Winter pine with drooping tiers of boughs under snow, light enough to plant a whole belt of them.",
      tags: ["civil", "site", "landscape", "pine", "spruce", "evergreen", "conifer", "snow", "winter", "vegetation"],
      boundsMm: { widthMm: 4500, depthMm: 4500, heightMm: 8600 },
      previewColor: "#26352b",
      materialIds: ["civil.foliage_evergreen", "civil.foliage_evergreen_snow", "civil.tree_bark"],
      featured: false,
    },
    buildSnowyPineUri,
  ),
  lazyVisualAsset(
    {
      id: CURATED_VISUAL_ASSET_ID.architecturalBollard,
      name: "Architectural Illuminated Site Bollard",
      domain: "civil",
      category: "site_furniture",
      catalogKind: "context",
      description: "Dark bronze anodized pedestrian pathway bollard on a chamfered concrete collar with warm-white LED diffuser core, horizontal anti-glare louver rings, and domed cap.",
      tags: ["civil", "site", "bollard", "lighting", "pathway", "exterior"],
      boundsMm: { widthMm: 260, depthMm: 260, heightMm: 1000 },
      previewColor: "#342c26",
      materialIds: ["civil.dark_bronze_metal", "civil.concrete_sidewalk", "electrical.luminaire_diffuser"],
      featured: true,
    },
    buildArchitecturalBollardUri,
  ),
];

/** Curated visual assets belonging to one domain (e.g. `"electrical"`, `"civil"`). */
export function curatedVisualAssetsForDomain(domain: string): readonly VisualAssetDef[] {
  return CURATED_VISUAL_ASSETS.filter((a) => a.domain === domain);
}
