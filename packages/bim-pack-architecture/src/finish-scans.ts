import type { MaterialTextureMaps } from "@permitzip/bim-pack/runtime";

/** Where an app serves `public/mutinybim/finishes`, which says who made each scan. A name holds its content's hash, so a new picture gets a new name. */
const FINISHES = "/mutinybim/finishes/";

/** `hashes`: of the color, normal and roughness pictures. `width` and `height`: what one picture covers, mm, as it was scanned. */
const scan = (name: string, hashes: readonly [string, string, string?], width: number, height = width, normalScale = 1): MaterialTextureMaps => ({
  albedo: `${FINISHES}${name}-color.${hashes[0]}.webp`,
  normal: `${FINISHES}${name}-normal.${hashes[1]}.webp`,
  ...(hashes[2] ? { roughness: `${FINISHES}${name}-roughness.${hashes[2]}.webp` } : {}),
  tileWidthMm: width,
  tileHeightMm: height,
  normalScale,
  scan: true,
});

/** Real surfaces for a Realistic view. A material wears one in its own color, so two materials can share one. */
export const FINISH_SCANS = {
  stucco: scan("stucco", ["15311f5741", "b3405f3452", "303483961c"], 1998),
  plaster: scan("plaster", ["6c8928dcb6", "ce4dbbd6c3", "ce0af6dede"], 2000),
  concrete: scan("concrete", ["d783aafe2b", "0f10a9103d", "8fdfb2f02e"], 3000),
  formedConcrete: scan("formed-concrete", ["4a9ac1c5f8", "45a2c8493b", "a66c9e0057"], 2710),
  block: scan("block", ["52f52ff1e1", "26295b08ed", "d8788ce8a4"], 2032, 2032, 0.5),
  oak: scan("oak", ["643475089a", "87f59faf9c", "24f2e48615"], 1830),
  /** Boards about 210 mm wide, along the floor's x. */
  planks: scan("planks", ["e5f2a7329c", "cd1c9db8e5"], 1700),
  walnut: scan("walnut", ["f9782cceb5", "34fa459178", "b13fb450f8"], 1800),
  slats: scan("slats", ["a3ad45939b", "c2d0478e5b", "d32ca8746d"], 2000),
  terrazzo: scan("terrazzo", ["0cca37344a", "bb2fc2c42a", "19fb79d3ce"], 1000, 1000, 0.2),
  brick: scan("brick", ["15751ecef9", "dea708a442", "b9e857e738"], 1400),
  tile: scan("tile", ["41ad3fb6e3", "0cfd33ca11", "64bf4dbd8d"], 2000),
  leather: scan("leather", ["57f0db5876", "4803110632", "d9d3e736a1"], 400),
  boucle: scan("boucle", ["9277a6f618", "9a9a44df3b", "4f0d19e23b"], 336, 331),
  corten: scan("corten", ["968c3c4735", "85f6a8c84c", "a272b35d44"], 2200),
} as const;
