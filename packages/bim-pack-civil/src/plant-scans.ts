import type { MaterialTextureMaps } from "@permitzip/bim-kernel";

/** Where an app serves `public/mutinybim/finishes`, which says who made each scan. A name holds its content's hash, so a new picture gets a new name. */
const FINISHES = "/mutinybim/finishes/";

/** A cut-out of one spray, clump or frond. `sizeMm`: how long it is on this plant. `scanColor`: of its leaves, which are never as green as in a drawing. */
const tuft = (picture: string, scanColor: string, sizeMm: number, tufts: { readonly stem?: string } = {}, heightMm = sizeMm): MaterialTextureMaps => ({
  albedo: `${FINISHES}${picture}.webp`,
  tileWidthMm: sizeMm,
  tileHeightMm: heightMm,
  scan: true,
  scanColor,
  tufts,
});

/** For plants with a woody stem: a tree drawn in one material has bark on its trunk. */
const WOODY = { stem: "civil.tree_bark" } as const;

const ground = (color: string, normal: string, sizeMm: number, normalScale: number): MaterialTextureMaps => ({
  albedo: `${FINISHES}${color}.webp`,
  normal: `${FINISHES}${normal}.webp`,
  tileWidthMm: sizeMm,
  tileHeightMm: sizeMm,
  normalScale,
  scan: true,
});

const [BROADLEAF, SMALL_LEAF, NARROW_LEAF, CONIFER, BLADES, FROND] = [
  "broadleaf-color.bdc94ebbb0", "smallleaf-color.ddff6d72d8", "narrowleaf-color.ea615e045a", "conifer-color.d6610cb4d2", "blades-color.5664a1c954", "frond-color.0f8698fa6e",
] as const;

/** What planting looks like in a Realistic view. A material wears one in its own color. */
export const PLANT_SCANS = {
  shadeTree: tuft(BROADLEAF, "#526a2f", 480, WOODY),
  conifer: tuft(CONIFER, "#374a2d", 620, WOODY),
  snowyConifer: tuft(CONIFER, "#cdd8e3", 620),
  shrub: tuft(SMALL_LEAF, "#586d36", 300, WOODY),
  groundcover: tuft(SMALL_LEAF, "#50662f", 220),
  olive: tuft(NARROW_LEAF, "#6d7552", 260, WOODY),
  tropical: tuft(BROADLEAF, "#4a6530", 900),
  grass: tuft(BLADES, "#8d8c58", 700),
  palm: tuft(FROND, "#5a6d3a", 1000),
  turf: tuft("turf-color.a86eae8813", "#5e7238", 220, {}, 90),
  mulch: ground("mulch-color.d24157d68b", "mulch-normal.674cd12cff", 1500, 1),
  bark: ground("bark-color.9de05a5e2f", "bark-normal.7f7cb68356", 1000, 1.2),
  lawn: { ...ground("lawn-color.270bea8f5f", "lawn-normal.502fe7dd48", 1000, 1), scanColor: "#5e7238", topped: "civil.turf_blades" },
} as const;
