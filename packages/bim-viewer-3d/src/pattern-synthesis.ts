// SPDX-License-Identifier: Apache-2.0
import type { MaterialPattern } from "@permitzip/bim-kernel";

/**
 * Paints a finish's pattern as plain arrays: no three.js and no page, so a
 * worker can do it (`pattern-worker.ts`) while someone is already walking.
 */

function clampByte(value: number): number {
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return Math.round(value);
}

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
/** Deterministic integer hash in [0, 1). */
function hash2(x: number, y: number, seed = 1337): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Seamless periodic 2D value noise in [0, 1] over a grid of `period x period` cells. */
function periodicNoise(u: number, v: number, periodX: number, periodY: number, seed: number): number {
  const px = Math.max(1, Math.round(periodX));
  const py = Math.max(1, Math.round(periodY));
  const fx = u * px;
  const fy = v * py;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);

  const ix0 = ((x0 % px) + px) % px;
  const iy0 = ((y0 % py) + py) % py;
  const ix1 = (ix0 + 1) % px;
  const iy1 = (iy0 + 1) % py;

  const n00 = hash2(ix0, iy0, seed);
  const n10 = hash2(ix1, iy0, seed);
  const n01 = hash2(ix0, iy1, seed);
  const n11 = hash2(ix1, iy1, seed);

  return lerp(lerp(n00, n10, sx), lerp(n01, n11, sx), sy);
}

/** Seamless multi-octave periodic fBm in [0, 1]. */
function periodicFbm(
  u: number,
  v: number,
  basePeriodX: number,
  basePeriodY: number,
  octaves: number,
  seed: number,
): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let px = basePeriodX;
  let py = basePeriodY;
  for (let o = 0; o < octaves; o++) {
    sum += periodicNoise(u, v, px, py, seed + o * 97) * amp;
    norm += amp;
    amp *= 0.5;
    px *= 2;
    py *= 2;
  }
  return norm > 0 ? sum / norm : 0.5;
}

/** Seamless 2D Worley / cellular distance helper returning nearest cell id, F1, and F2 - F1 edge distance. */
function periodicVoronoi(
  u: number,
  v: number,
  cells: number,
  seed: number,
): { readonly cellId: number; readonly f1: number; readonly edge: number } {
  const gx = u * cells;
  const gy = v * cells;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);
  let f1 = 1e9;
  let f2 = 1e9;
  let bestId = 0;

  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = ix + dx;
      const cy = iy + dy;
      const wx = ((cx % cells) + cells) % cells;
      const wy = ((cy % cells) + cells) % cells;
      const jx = cx + 0.15 + hash2(wx, wy, seed) * 0.7;
      const jy = cy + 0.15 + hash2(wx, wy, seed + 53) * 0.7;
      const dist = Math.hypot(gx - jx, gy - jy);
      if (dist < f1) {
        f2 = f1;
        f1 = dist;
        bestId = hash2(wx, wy, seed + 131);
      } else if (dist < f2) {
        f2 = dist;
      }
    }
  }
  return { cellId: bestId, f1, edge: Math.max(0, f2 - f1) };
}

/**
 * Pure Sobel 3x3 tangent-space normal map generator from a tileable grayscale
 * heightfield (`Uint8Array` of length >= `size * rows`, `rows` as `size` unless given). Returns packed RGBA
 * bytes with unit-length tangent-space normals encoded into `[0, 255]`, where
 * a flat surface maps cleanly to `(128, 128, 255, 255)`.
 */
export function heightFieldToNormalRgba(
  height: Uint8Array,
  size: number,
  strength: number,
  rows = size,
): Uint8ClampedArray<ArrayBuffer> {
  if (size <= 0 || rows <= 0) return new Uint8ClampedArray(0);
  const out = new Uint8ClampedArray(size * rows * 4);
  const s = Number.isFinite(strength) ? strength : 1;
  const factor = s / 255;

  const sample = (x: number, y: number): number => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % rows) + rows) % rows;
    return height[wy * size + wx] ?? 0;
  };

  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < size; x++) {
      const tl = sample(x - 1, y - 1);
      const tc = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const ml = sample(x - 1, y);
      const mr = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const bc = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const dx = tr + 2 * mr + br - (tl + 2 * ml + bl);
      const dy = bl + 2 * bc + br - (tl + 2 * tc + tr);

      // OpenGL tangent-space convention (+X right, +Y up on flipped canvas textures, +Z out).
      const rawX = -dx * factor;
      const rawY = dy * factor;
      const rawZ = 1;
      const invLen = 1 / Math.hypot(rawX, rawY, rawZ);
      const nx = rawX * invLen;
      const ny = rawY * invLen;
      const nz = rawZ * invLen;

      const idx = (y * size + x) * 4;
      out[idx] = clampByte((nx * 0.5 + 0.5) * 255);
      out[idx + 1] = clampByte((ny * 0.5 + 0.5) * 255);
      out[idx + 2] = clampByte((nz * 0.5 + 0.5) * 255);
      out[idx + 3] = 255;
    }
  }
  return out;
}
export type PatternVariant =
  | "default"
  | "marble"
  | "terrazzo"
  | "limestone"
  | "standing_seam"
  | "corten"
  | "brushed"
  | "smooth"
  | "planks"
  | "veneer"
  | "fluted"
  | "board"
  | "formed"
  | "block"
  | "ceramic"
  | "acoustic"
  | "barrel"
  | "leather"
  | "boucle"
  | "carpet"
  | "foam"
  | "turf"
  | "asphalt"
  | "mulch";

/** The ways wool's fibers lie, as whole steps along u and v, and each one's seed. */
const FIBER_WAYS = [[1, 0, 1201], [0, 1, 1213], [1, 1, 1217], [1, -1, 1223], [2, 1, 1229], [1, 2, 1231], [2, -1, 1237], [1, -2, 1249]] as const;

export interface SynthesizedPbrBuffers {
  readonly albedo: Uint8ClampedArray<ArrayBuffer>;
  readonly height: Uint8Array;
  readonly roughness: Uint8Array;
  readonly ao: Uint8Array;
  readonly sobelStrength: number;
  readonly normalScale: number;
}

export function synthesizePatternBuffers(
  pattern: MaterialPattern,
  variant: PatternVariant,
  baseRgb: readonly [number, number, number],
  size: number,
): SynthesizedPbrBuffers {
  const [br, bg, bb] = baseRgb;
  const count = size * size;
  const albedo = new Uint8ClampedArray(count * 4);
  const height = new Uint8Array(count);
  const roughness = new Uint8Array(count);
  const ao = new Uint8Array(count);

  let sobelStrength = 1.4;
  let normalScale = 0.85;

  const setPixel = (
    idx: number,
    r: number,
    g: number,
    b: number,
    h: number,
    rough: number,
    occ: number,
  ): void => {
    const p = idx * 4;
    albedo[p] = clampByte(r);
    albedo[p + 1] = clampByte(g);
    albedo[p + 2] = clampByte(b);
    albedo[p + 3] = 255;
    height[idx] = clampByte(h);
    roughness[idx] = clampByte(rough);
    ao[idx] = clampByte(occ);
  };

  switch (pattern) {
    case "brick": {
      sobelStrength = 2.1;
      normalScale = 1.25;
      const rows = 16;
      const cols = 6;
      const mortarR = br * 0.38 + 114;
      const mortarG = bg * 0.38 + 110;
      const mortarB = bb * 0.38 + 104;
      const jointU = 0.055; // fraction of brick width
      const jointV = 0.135; // fraction of brick height
      const bevelU = 0.04;
      const bevelV = 0.095;

      for (let y = 0; y < size; y++) {
        const v = y / size;
        const rowF = v * rows;
        const row = Math.floor(rowF);
        const lv = rowF - row;
        const rowOffset = (row & 1) * 0.5;

        for (let x = 0; x < size; x++) {
          const u = x / size;
          const colF = u * cols + rowOffset;
          const col = Math.floor(colF);
          const lu = colF - col;
          const wrapCol = ((col % cols) + cols) % cols;

          const edgeDistU = Math.min(lu, 1 - lu);
          const edgeDistV = Math.min(lv, 1 - lv);
          const maskU = smoothstep(jointU * 0.5, jointU * 0.5 + bevelU, edgeDistU);
          const maskV = smoothstep(jointV * 0.5, jointV * 0.5 + bevelV, edgeDistV);
          const brickMask = maskU * maskV;

          const fine = (periodicFbm(u, v, 24, 24, 3, 19) - 0.5) * 18;
          const micro = (hash2(x, y, 47) - 0.5) * 9;
          const kilnTone = (hash2(wrapCol + 13, row + 7, 23) - 0.5) * 26;
          const kilnWarm = (hash2(wrapCol + 31, row + 11, 59) - 0.5) * 12;

          const faceR = br + kilnTone * 0.8 + kilnWarm + fine * 0.7 + micro * 0.4;
          const faceG = bg + kilnTone * 0.65 + fine * 0.6 + micro * 0.35;
          const faceB = bb + kilnTone * 0.5 - kilnWarm * 0.3 + fine * 0.5 + micro * 0.3;

          const mGrain = (hash2(x, y, 71) - 0.5) * 14 + fine * 0.35;
          const r = lerp(mortarR + mGrain, faceR, brickMask);
          const g = lerp(mortarG + mGrain, faceG, brickMask);
          const b = lerp(mortarB + mGrain, faceB, brickMask);

          const h = lerp(52 + mGrain * 0.6, 198 + kilnTone * 0.35 + fine * 0.9 + micro * 0.4, brickMask);
          // Mortar is very matte; brick face has subtle kiln variation.
          const rough = lerp(250, 212 + (hash2(wrapCol, row, 89) - 0.5) * 26 + fine * 0.5, brickMask);
          // Deep crevice AO in mortar joints and along the bevel rim.
          const occ = lerp(122, 250 + micro * 0.3, smoothstep(0.05, 0.9, brickMask));

          setPixel(y * size + x, r, g, b, h, rough, occ);
        }
      }
      break;
    }

    case "wood": {
      if (variant === "veneer") {
        // One continuous sheet with upright grain, as doors, cabinets, stairs and rails are made: no boards, no joints.
        sobelStrength = 0.7;
        normalScale = 0.4;
        for (let y = 0; y < size; y++) {
          const v = y / size;
          for (let x = 0; x < size; x++) {
            const u = x / size;
            // Wide growth rings, drawn out along the grain, over fine pores.
            const rings = Math.sin((u * 14 + (periodicFbm(u, v, 5, 2, 3, 71) - 0.5) * 9) * Math.PI * 2);
            const late = Math.pow(rings * 0.5 + 0.5, 2.4);
            const fiber = (periodicNoise(u, v, 128, 6, 89) - 0.5) * 12 + (periodicNoise(u, v, 220, 14, 97) - 0.5) * 8;
            const cast = (periodicFbm(u, v, 6, 2, 2, 113) - 0.5) * 14;
            const delta = cast + fiber - (late - 0.35) * 16;
            setPixel(y * size + x, br + delta, bg + delta * 0.88, bb + delta * 0.7, 150 + fiber * 0.9 - late * 6, 214 + fiber * 0.7 + late * 10, 252);
          }
        }
        break;
      }
      sobelStrength = 1.65;
      normalScale = 0.95;
      const planks = 8;
      const grooveV = 0.045;
      const bevelV = 0.04;

      for (let y = 0; y < size; y++) {
        const v = y / size;
        const plankF = v * planks;
        const plank = Math.floor(plankF);
        const lv = plankF - plank;
        const plankSeed = plank * 17 + 71;
        const plankTone = (hash2(plank, 3, 71) - 0.5) * 20;
        const plankWarm = (hash2(plank, 9, 97) - 0.5) * 10;
        const buttU = 0.15 + hash2(plank, 5, 131) * 0.7;
        const knotU = 0.18 + hash2(plank, 11, 167) * 0.64;
        const knotV = 0.3 + hash2(plank, 13, 193) * 0.4;
        const hasKnot = hash2(plank, 17, 211) > 0.62;

        const edgeV = Math.min(lv, 1 - lv);
        const plankMaskV = smoothstep(grooveV * 0.5, grooveV * 0.5 + bevelV, edgeV);

        for (let x = 0; x < size; x++) {
          const u = x / size;
          // Staggered butt joint across the plank
          const dButtRaw = Math.abs(u - buttU);
          const dButt = Math.min(dButtRaw, 1 - dButtRaw);
          const buttMask = smoothstep(0.0025, 0.0075, dButt);
          const plankMask = plankMaskV * buttMask;

          // Subtle ring distortion around wood knots
          let knotWarp = 0;
          let knotDark = 0;
          if (hasKnot) {
            let ku = u - knotU;
            if (ku > 0.5) ku -= 1;
            if (ku < -0.5) ku += 1;
            const kv = (lv - knotV) * 0.45;
            const kd = Math.hypot(ku * 4.5, kv * 3.2);
            if (kd < 0.25) {
              const kf = 1 - kd / 0.25;
              knotWarp = kf * kf * 3.4;
              knotDark = kf * kf * 28;
            }
          }

          const warp = (periodicFbm(u, v, 4, 16, 3, plankSeed) - 0.5) * 2.2;
          const ringPhase = (lv * 7.5 + warp + knotWarp + Math.sin(u * Math.PI * 2 + plank * 1.9) * 0.55) * Math.PI * 2;
          const ring = Math.sin(ringPhase) * 0.5 + 0.5;
          const latewood = Math.pow(ring, 2.2);
          const fineFiber = (periodicNoise(u, v, 12, 96, plankSeed + 31) - 0.5) * 10;

          const delta = plankTone + (latewood - 0.5) * 22 + fineFiber - knotDark;
          const faceR = br + delta + plankWarm * 0.6;
          const faceG = bg + delta * 0.86 + plankWarm * 0.2;
          const faceB = bb + delta * 0.68 - plankWarm * 0.25;

          const grooveR = br * 0.48;
          const grooveG = bg * 0.46;
          const grooveB = bb * 0.44;

          const r = lerp(grooveR, faceR, plankMask);
          const g = lerp(grooveG, faceG, plankMask);
          const b = lerp(grooveB, faceB, plankMask);

          const h = lerp(52, 168 + latewood * 18 + fineFiber * 1.3 - knotDark * 0.4, plankMask);
          // Grooves are matte dark; dense latewood streaks are subtly smoother/satiny than earlywood.
          const rough = lerp(248, 224 - latewood * 42 + fineFiber * 0.5, plankMask);
          const occ = lerp(108, 248 - (1 - latewood) * 10, smoothstep(0.08, 0.92, plankMask));

          setPixel(y * size + x, r, g, b, h, rough, occ);
        }
      }
      break;
    }

    case "concrete": {
      sobelStrength = variant === "fluted" ? 2.2 : 1.5;
      normalScale = variant === "fluted" ? 1.25 : 0.95;

      for (let y = 0; y < size; y++) {
        const v = y / size;
        for (let x = 0; x < size; x++) {
          const u = x / size;
          const macro = (periodicFbm(u, v, 4, 4, 4, 29) - 0.5) * 22;
          const fine = (periodicFbm(u, v, 24, 24, 3, 61) - 0.5) * 12;
          const grit = (hash2(x, y, 83) - 0.5) * 7;

          let relief = 148 + macro * 0.8 + fine * 1.1 + grit * 0.5;
          let jointMask = 1;
          let occ = 248 - Math.max(0, -fine) * 1.1;
          let rough = 212 + macro * 1.3 + fine * 1.1;
          let shade = macro + fine * 0.65 + grit * 0.45;

          if (variant === "fluted") {
            // Vertical fluted architectural precast ribs
            const flutes = 16;
            const wave = Math.cos(u * flutes * Math.PI * 2);
            const fluteHeight = (wave * 0.5 + 0.5) * 90;
            relief = 96 + fluteHeight + fine * 0.8;
            shade += wave * 10;
            occ = lerp(162, 252, smoothstep(-0.9, 0.6, wave));
            rough = lerp(242, 206, smoothstep(-0.8, 0.8, wave)) + fine * 0.6;
          } else if (variant === "block") {
            // Running bond, about 400 x 200 mm: four blocks and eight courses to 1.5 m, with flush joints.
            const course = v * 8, along = u * 4 + (Math.floor(course) % 2) * 0.5;
            const up = Math.abs((course % 1) - 0.5), over = Math.abs((along % 1) - 0.5);
            jointMask = 1 - Math.max(smoothstep(0.47, 0.49, up), smoothstep(0.485, 0.495, over));
            const tone = (hash2(Math.floor(along) % 4, Math.floor(course), 157) - 0.5) * 9;
            shade += tone * jointMask + (1 - jointMask) * 10;
            relief = lerp(relief - 14, relief, jointMask);
            rough = lerp(240, rough, jointMask);
          } else if (variant === "board" || variant === "formed") {
            // Horizontal formwork seams (4 lifts) + vertical panel seam
            const panelRows = variant === "board" ? 10 : 4;
            const liftF = v * panelRows;
            const lift = Math.floor(liftF);
            const lv = liftF - lift;
            const seamDistV = Math.min(lv, 1 - lv);
            const seamV = smoothstep(0.004, 0.014, seamDistV);

            const seamDistU = Math.min(Math.abs(u - 0.5), Math.min(u, 1 - u));
            const seamU = variant === "board" ? 1 : smoothstep(0.001, 0.004, seamDistU);
            jointMask = seamV * seamU;

            if (variant === "board") {
              // Subtle horizontal timber shuttering grain imprint
              const boardTone = (hash2(lift, 7, 149) - 0.5) * 12;
              const boardGrain = Math.sin((lv * 9 + periodicNoise(u, v, 6, 32, 151) * 1.4) * Math.PI * 2) * 5;
              shade += boardTone + boardGrain * 0.7;
              relief += boardGrain * 1.4;
            } else {
              // Cast-in-place architectural form-tie cones (2 per horizontal panel)
              for (const tx of [0.25, 0.75]) {
                const ty = (lift + 0.5) / panelRows;
                const d = Math.hypot(u - tx, v - ty);
                if (d < 0.014) {
                  const cone = smoothstep(0.004, 0.014, d);
                  relief = lerp(112, relief, cone);
                  occ = Math.min(occ, lerp(190, 248, cone));
                  shade -= (1 - cone) * 14;
                  rough = lerp(248, rough, cone);
                }
              }
            }

            relief = lerp(128, relief, jointMask);
            occ = Math.min(occ, lerp(210, 250, jointMask));
            shade -= (1 - jointMask) * 9;
            rough = lerp(248, rough, jointMask);
          }

          setPixel(y * size + x, br + shade, bg + shade, bb + shade * 0.96, relief, rough, occ);
        }
      }
      break;
    }

    case "stone": {
      if (variant === "marble") {
        sobelStrength = 0.8;
        normalScale = 0.1;
        // Every noise is read along and across the bed, which runs aslant: both turn over whole tiles, so the slab still repeats without a seam.
        for (let y = 0; y < size; y++) {
          const v = y / size;
          for (let x = 0; x < size; x++) {
            const u = x / size;
            const bend = periodicFbm(u, v, 3, 3, 5, 307) - 0.5, shake = periodicFbm(u, v, 11, 11, 3, 311) - 0.5;
            const along = u + v + bend * 0.2, across = v - u + bend * 0.42 + shake * 0.07;
            // A vein lies where a slow noise passes its middle. It has its own width and strength at each place, and mostly none.
            const vein = (runs: number, beds: number, seed: number, width: number, share: number) => {
              const here = smoothstep(1 - share, 1.25 - share, periodicFbm(along, across, 3, 4, 2, seed + 13));
              if (here === 0) return 0;
              const off = Math.abs(periodicFbm(along, across, runs, beds, 2, seed) - 0.5), swell = periodicFbm(along, across, 5, 5, 2, seed + 7);
              const w = width * (0.25 + 2.2 * swell * swell);
              // A fine dark thread in a wide soft stain.
              return here * (0.62 * Math.exp(-((off / w) ** 2)) + 0.38 * Math.exp(-((off / (w * 5)) ** 2)));
            };
            const veins = clamp01(vein(2, 3, 331, 0.011, 0.56) + 0.6 * vein(3, 6, 367, 0.009, 0.5) + 0.3 * vein(5, 13, 401, 0.012, 0.46));
            const cloud = smoothstep(0.38, 0.72, periodicFbm(along, across, 2, 4, 5, 431)), grain = (hash2(x, y, 443) - 0.5) * 3;
            // Dark marble has light veins.
            const dark = br + bg + bb < 260, shade = dark ? veins * 74 + cloud * 10 + grain : -(veins * 62 + cloud * 13) + grain;
            // A polished face: what differs is how much it shines, hardly how it stands.
            setPixel(y * size + x, br + shade, bg + shade * 0.97, bb + shade * 0.92, 150 - veins * 10, 196 + veins * 34 + cloud * 10 + grain, 252 - veins * 10);
          }
        }
      } else if (variant === "terrazzo") {
        sobelStrength = 0.85;
        normalScale = 0.32;
        for (let y = 0; y < size; y++) {
          const v = y / size;
          for (let x = 0; x < size; x++) {
            const u = x / size;
            // Fine honed architectural terrazzo chips (~10–25 mm across a 1.5 m tile)
            const coarse = periodicVoronoi(u, v, 44, 401);
            const fine = periodicVoronoi(u + 0.21, v + 0.37, 88, 409);
            const binderNoise = (periodicFbm(u, v, 24, 24, 3, 419) - 0.5) * 8;

            const isCoarseChip = coarse.f1 < 0.19 && coarse.cellId > 0.44;
            const isFineChip = !isCoarseChip && fine.f1 < 0.18 && fine.cellId > 0.38;

            let r = br + binderNoise;
            let g = bg + binderNoise;
            let b = bb + binderNoise * 0.92;
            let h = 148 + binderNoise * 0.5;
            let rough = 224 + binderNoise * 0.8;
            let occ = 248;

            if (isCoarseChip || isFineChip) {
              const cid = isCoarseChip ? coarse.cellId : fine.cellId;
              const chipEdge = smoothstep(0.015, 0.055, isCoarseChip ? coarse.edge : fine.edge);
              if (cid > 0.85) {
                // Dark charcoal basalt fleck
                r = lerp(r, 94, chipEdge * 0.85);
                g = lerp(g, 94, chipEdge * 0.85);
                b = lerp(b, 92, chipEdge * 0.85);
              } else if (cid > 0.70) {
                // Warm travertine / taupe marble fleck
                r = lerp(r, 194, chipEdge * 0.8);
                g = lerp(g, 178, chipEdge * 0.8);
                b = lerp(b, 154, chipEdge * 0.8);
              } else if (cid > 0.54) {
                // Muted dove-grey limestone fleck
                r = lerp(r, 174, chipEdge * 0.78);
                g = lerp(g, 174, chipEdge * 0.78);
                b = lerp(b, 170, chipEdge * 0.78);
              } else {
                // Bright ivory quartz chip
                r = lerp(r, Math.min(246, br + 18), chipEdge * 0.82);
                g = lerp(g, Math.min(244, bg + 16), chipEdge * 0.82);
                b = lerp(b, Math.min(240, bb + 14), chipEdge * 0.82);
              }
              h = lerp(140, 160, chipEdge);
              rough = lerp(232, 172, chipEdge);
              occ = lerp(228, 252, chipEdge);
            }

            setPixel(y * size + x, r, g, b, h, rough, occ);
          }
        }
      } else {
        // Sedimentary architectural limestone
        sobelStrength = 1.5;
        normalScale = 0.85;
        for (let y = 0; y < size; y++) {
          const v = y / size;
          for (let x = 0; x < size; x++) {
            const u = x / size;
            const strata = Math.sin((v * 10 + periodicFbm(u, v, 3, 6, 3, 431) * 0.9) * Math.PI * 2);
            const mottle = (periodicFbm(u, v, 8, 12, 4, 439) - 0.5) * 18;
            const pitNoise = periodicNoise(u, v, 40, 40, 443);
            const pit = pitNoise < 0.14 ? (0.14 - pitNoise) / 0.14 : 0;

            const delta = strata * 8 + mottle - pit * 22;
            const r = br + delta;
            const g = bg + delta * 0.96;
            const b = bb + delta * 0.88;
            const h = 156 + strata * 10 + mottle * 0.9 - pit * 54;
            const rough = 214 + mottle * 0.8 + pit * 36;
            const occ = 248 - pit * 72;

            setPixel(y * size + x, r, g, b, h, rough, occ);
          }
        }
      }
      break;
    }

    case "metal": {
      if (variant === "standing_seam") {
        sobelStrength = 2.0;
        normalScale = 1.15;
        const panels = 6;
        for (let y = 0; y < size; y++) {
          const v = y / size;
          for (let x = 0; x < size; x++) {
            const u = x / size;
            const pf = u * panels;
            const lu = pf - Math.floor(pf);
            const panNoise = (periodicFbm(u, v, 12, 12, 3, 503) - 0.5) * 7;
            // Subtle architectural oil-canning across the flat metal pan
            const oilCan = Math.sin(lu * Math.PI) * Math.sin(v * Math.PI * 4) * 3.5;

            // Raised vertical lock-seam rib at lu in [0, 0.075]
            let h = 130 + oilCan + panNoise * 0.4;
            let shade = oilCan * 1.1 + panNoise;
            let rough = 192 + panNoise * 1.4;
            let occ = 250;

            if (lu < 0.075) {
              const ribProfile = Math.sin((lu / 0.075) * Math.PI);
              h = 132 + ribProfile * 112;
              shade += (ribProfile - 0.3) * 18;
              rough = lerp(224, 182, ribProfile);
              occ = lerp(164, 255, ribProfile);
            } else if (lu < 0.115) {
              // Crisp shadow-line recess immediately adjacent to standing-seam fold
              const t = (lu - 0.075) / 0.04;
              h = lerp(108, 130, t);
              shade -= (1 - t) * 26;
              rough = lerp(236, 192, t);
              occ = lerp(128, 250, t);
            } else if (lu > 0.96) {
              const t = (1 - lu) / 0.04;
              occ = lerp(158, 250, t);
              shade -= (1 - t) * 14;
            }

            setPixel(y * size + x, br + shade, bg + shade, bb + shade, h, rough, occ);
          }
        }
      } else if (variant === "corten") {
        sobelStrength = 1.75;
        normalScale = 1.05;
        for (let y = 0; y < size; y++) {
          const v = y / size;
          for (let x = 0; x < size; x++) {
            const u = x / size;
            const bloom = periodicFbm(u, v, 4, 4, 4, 521);
            const streak = periodicFbm(u, v, 10, 3, 3, 523);
            const pit = periodicFbm(u, v, 32, 32, 2, 541);
            const rust = clamp01(bloom * 0.65 + streak * 0.35);

            // Blend warm rust oxide orange, deep iron umber, and dark mill-scale pockets
            const oxideR = lerp(br * 0.62, Math.min(255, br * 1.24 + 22), rust);
            const oxideG = lerp(bg * 0.56, Math.min(255, bg * 1.12 + 6), rust);
            const oxideB = lerp(bb * 0.65, bb * 0.85, rust);
            const grain = (pit - 0.5) * 18;

            const h = 132 + (rust - 0.5) * 34 + (pit - 0.5) * 42;
            // Chalky rust patches are very matte; residual mill-scale pockets remain semi-metallic
            const rough = lerp(164, 248, smoothstep(0.22, 0.78, rust)) + (pit - 0.5) * 16;
            const occ = 238 - (1 - pit) * 52;

            setPixel(y * size + x, oxideR + grain, oxideG + grain * 0.75, oxideB + grain * 0.55, h, rough, occ);
          }
        }
      } else {
        // One smooth sheet: a painted or anodized face shows only its faint tooth, a brushed one the lines of its brush.
        // No joints: a pattern can't know where a column, a frame or a duct has them.
        const brushed = variant === "brushed";
        sobelStrength = brushed ? 0.8 : 0.4;
        normalScale = brushed ? 0.35 : 0.2;
        for (let y = 0; y < size; y++) {
          const v = y / size;
          for (let x = 0; x < size; x++) {
            const u = x / size;
            const tooth = (hash2(x, y, 577) - 0.5) * 3;
            const line = brushed ? (periodicNoise(u, v, 4, 192, 569) - 0.5) * 9 : (periodicNoise(u, v, 96, 96, 571) - 0.5) * 3;
            const cloud = (periodicFbm(u, v, 3, 3, 2, 587) - 0.5) * 4;
            const shade = line * 0.6 + tooth * 0.5 + cloud;
            setPixel(y * size + x, br + shade, bg + shade, bb + shade, 140 + line + tooth * 0.5, 222 + line * 1.4 + cloud * 2, 254);
          }
        }
      }
      break;
    }

    case "tile": {
      if (variant === "barrel") {
        // Half-round clay tiles: six barrels across a tile and four courses down it (250 mm cover, 375 mm exposure at
        // the box-mapped 1.5 m tile). Each barrel is a raised half round over a dark pan; each course's butt overlaps
        // the one below it with a thick edge and a shadow line under it.
        sobelStrength = 2.4;
        normalScale = 1.35;
        const cols = 6;
        const rows = 4;
        for (let y = 0; y < size; y++) {
          const v = y / size;
          const rowF = v * rows;
          const row = Math.floor(rowF);
          const lv = rowF - row;
          // Each course thickens toward its butt (lv → 1) and drops into the shadow of the next course's lap.
          const lap = smoothstep(0.0, 0.08, lv);
          const butt = 0.82 + 0.18 * lv;
          for (let x = 0; x < size; x++) {
            const u = x / size;
            const colF = u * cols + (row & 1) * 0.06;
            const col = Math.floor(colF);
            const lu = colF - col;
            const across = 2 * lu - 1;
            const crown = Math.sqrt(Math.max(0, 1 - across * across));
            const pan = smoothstep(0.86, 1.0, Math.abs(across));
            const wrapCol = ((col % cols) + cols) % cols;
            const kiln = (hash2(wrapCol + 3, row + 41, 811) - 0.5) * 34;
            const warm = (hash2(wrapCol + 7, row + 59, 823) - 0.5) * 16;
            const grain = (periodicFbm(u, v, 24, 24, 3, 829) - 0.5) * 14 + (hash2(x, y, 831) - 0.5) * 7;
            const lit = crown * 0.75 + 0.25;
            const shade = lerp(1, 0.42, pan) * lerp(0.55, 1, lap);
            const r = (br + kiln + warm + grain) * lerp(0.82, 1.06, lit) * shade;
            const g = (bg + kiln * 0.8 + grain * 0.9) * lerp(0.82, 1.06, lit) * shade;
            const b = (bb + kiln * 0.6 - warm * 0.4 + grain * 0.8) * lerp(0.82, 1.06, lit) * shade;
            const h = 40 + 200 * crown * butt * lap + grain * 0.5;
            const rough = 214 + (hash2(wrapCol, row, 839) - 0.5) * 24 + pan * 30;
            const occ = 255 * lerp(0.45, 1, crown) * lerp(0.5, 1, lap);
            setPixel(y * size + x, r, g, b, h, rough, occ);
          }
        }
        break;
      }
      const isCeramic = variant === "ceramic";
      sobelStrength = isCeramic ? 1.85 : 1.55;
      normalScale = isCeramic ? 0.9 : 0.85;
      const jointHalf = isCeramic ? 0.014 : 0.016;
      const bevel = isCeramic ? 0.022 : 0.018;

      for (let y = 0; y < size; y++) {
        const v = y / size;
        const distV = Math.min(v, 1 - v);
        const maskV = smoothstep(jointHalf, jointHalf + bevel, distV);

        for (let x = 0; x < size; x++) {
          const u = x / size;
          const distU = Math.min(u, 1 - u);
          const maskU = smoothstep(jointHalf, jointHalf + bevel, distU);
          const tileMask = maskU * maskV;

          if (isCeramic) {
            // Subtle kiln-glaze undulation + crisp beveled grout perimeter
            const glaze = (periodicFbm(u, v, 4, 4, 3, 601) - 0.5) * 9;
            const groutTone = (hash2(x, y, 607) - 0.5) * 10;
            const groutR = br * 0.68 + 26 + groutTone;
            const groutG = bg * 0.68 + 25 + groutTone;
            const groutB = bb * 0.68 + 23 + groutTone;

            const r = lerp(groutR, br + glaze, tileMask);
            const g = lerp(groutG, bg + glaze, tileMask);
            const b = lerp(groutB, bb + glaze, tileMask);
            const h = lerp(64, 192 + glaze * 1.1, tileMask);
            // Glossy glazed ceramic face vs high-roughness matte sanded grout
            const rough = lerp(248, 178 + glaze * 1.4, tileMask);
            const occ = lerp(136, 252, smoothstep(0.08, 0.9, tileMask));

            setPixel(y * size + x, r, g, b, h, rough, occ);
          } else {
            // Acoustic ceiling tile (ACT): mineral fiber grain + pinholes + T-bar reveal
            const grain = (periodicFbm(u, v, 20, 20, 3, 613) - 0.5) * 11;
            const pinholeRaw = periodicNoise(u, v, 48, 48, 619);
            const pinhole = pinholeRaw < 0.085 ? (0.085 - pinholeRaw) / 0.085 : 0;

            const faceR = br + grain - pinhole * 26;
            const faceG = bg + grain - pinhole * 26;
            const faceB = bb + grain - pinhole * 25;
            const runnerR = br * 0.78;
            const runnerG = bg * 0.78;
            const runnerB = bb * 0.78;

            const r = lerp(runnerR, faceR, tileMask);
            const g = lerp(runnerG, faceG, tileMask);
            const b = lerp(runnerB, faceB, tileMask);
            const h = lerp(74, 178 + grain * 0.9 - pinhole * 64, tileMask);
            const rough = lerp(206, 240 + pinhole * 14, tileMask);
            const occ = lerp(146, 250 - pinhole * 78, tileMask);

            setPixel(y * size + x, r, g, b, h, rough, occ);
          }
        }
      }
      break;
    }

    case "gypsum": {
      sobelStrength = 0.75;
      normalScale = 0.35;
      for (let y = 0; y < size; y++) {
        const v = y / size;
        for (let x = 0; x < size; x++) {
          const u = x / size;
          // Broad architectural lime-wash / troweled plaster clouds + delicate mineral tooth
          const trowel = (periodicFbm(u, v, 3, 3, 4, 701) - 0.5) * 11;
          const fine = (periodicNoise(u, v, 48, 48, 709) - 0.5) * 4.5;
          const micro = (hash2(x, y, 719) - 0.5) * 2.5;
          const delta = trowel + fine * 0.55 + micro * 0.4;

          const h = 140 + trowel * 1.4 + fine * 1.1 + micro;
          const rough = 224 + trowel * 1.6 + fine;
          const occ = 250 - Math.max(0, -trowel) * 0.9;

          setPixel(y * size + x, br + delta, bg + delta, bb + delta * 0.97, h, rough, occ);
        }
      }
      break;
    }

    case "fabric": {
      if (variant === "carpet") {
        // Low pile. At the default 1500 mm repeat a texel covers several fibres.
        // Blend short runs of yarn across the nap with finer, irregular tips.
        sobelStrength = 1.15;
        normalScale = 0.55;
        for (let y = 0; y < size; y++) {
          const v = y / size;
          for (let x = 0; x < size; x++) {
            const u = x / size;
            const yarn = periodicNoise(u, v, 224, 56, 829) - 0.5;
            const tip = periodicNoise(u, v, 336, 288, 839) - 0.5;
            const blend = periodicNoise(u, v, 35, 19, 853) - 0.5;
            const shade = yarn * 32 + tip * 42 + blend * 16;
            const h = 128 + tip * 46 + yarn * 14;
            const rough = 242 - tip * 18;
            const occ = 240 + tip * 28;
            setPixel(y * size + x, br + shade + blend * 5, bg + shade, bb + shade - blend * 5, h, rough, occ);
          }
        }
      } else if (variant === "leather") {
        sobelStrength = 1.45;
        normalScale = 0.85;
        for (let y = 0; y < size; y++) {
          const v = y / size;
          for (let x = 0; x < size; x++) {
            const u = x / size;
            const pebble = periodicVoronoi(u, v, 36, 809);
            const crease = (periodicFbm(u, v, 4, 4, 3, 811) - 0.5) * 14;
            const dome = smoothstep(0.02, 0.22, pebble.edge);

            const shade = crease + (dome - 0.5) * 12;
            const h = 114 + dome * 68 + crease * 1.1;
            // Pebble domes catch a supple satin sheen; valleys stay slightly more matte
            const rough = lerp(236, 182, dome) + crease * 0.8;
            const occ = lerp(196, 252, dome);

            setPixel(y * size + x, br + shade, bg + shade * 0.85, bb + shade * 0.72, h, rough, occ);
          }
        }
      } else {
        // Woven bouclé upholstery: warp/weft basket weave + organic yarn slub loops
        sobelStrength = 1.75;
        normalScale = 1.05;
        const threads = 44;
        for (let y = 0; y < size; y++) {
          const v = y / size;
          const ty = v * threads;
          const row = Math.floor(ty);
          const lv = ty - row;
          for (let x = 0; x < size; x++) {
            const u = x / size;
            const tx = u * threads;
            const col = Math.floor(tx);
            const lu = tx - col;

            const isWarp = ((row + col) & 1) === 0;
            const across = isWarp ? lu : lv;
            const along = isWarp ? lv : lu;
            const threadProfile = Math.sin(across * Math.PI) * (0.65 + 0.35 * Math.sin(along * Math.PI));
            const slub = (periodicFbm(u, v, 14, 14, 3, 823) - 0.5) * 18;
            const yarnTone = (hash2(col, row, 827) - 0.5) * 10;

            const shade = (threadProfile - 0.5) * 20 + slub * 0.7 + yarnTone;
            const h = 92 + threadProfile * 106 + slub * 1.2;
            const rough = 244 - threadProfile * 16 + Math.abs(slub) * 0.4;
            const occ = lerp(164, 252, smoothstep(0.1, 0.85, threadProfile));

            setPixel(y * size + x, br + shade, bg + shade * 0.96, bb + shade * 0.92, h, rough, occ);
          }
        }
      }
      break;
    }

    case "earth": {
      if (variant === "turf") {
        sobelStrength = 1.9;
        normalScale = 1.15;
        for (let y = 0; y < size; y++) {
          const v = y / size;
          for (let x = 0; x < size; x++) {
            const u = x / size;
            const patch = (periodicFbm(u, v, 5, 5, 3, 907) - 0.5) * 24;
            const bladeA = periodicNoise(u, v, 64, 18, 911);
            const bladeB = periodicNoise(u + 0.31, v + 0.17, 20, 64, 919);
            const blades = Math.max(bladeA, bladeB);
            const tip = smoothstep(0.42, 0.92, blades);

            const r = br + patch * 0.8 + (tip - 0.45) * 24;
            const g = bg + patch + (tip - 0.4) * 34;
            const b = bb + patch * 0.55 + (tip - 0.5) * 12;
            const h = 82 + blades * 138 + patch * 0.5;
            const rough = 248 - tip * 24;
            const occ = lerp(136, 252, tip);

            setPixel(y * size + x, r, g, b, h, rough, occ);
          }
        }
      } else if (variant === "asphalt") {
        sobelStrength = 1.8;
        normalScale = 1.1;
        for (let y = 0; y < size; y++) {
          const v = y / size;
          for (let x = 0; x < size; x++) {
            const u = x / size;
            const binder = (periodicFbm(u, v, 6, 6, 3, 929) - 0.5) * 14;
            const agg = periodicVoronoi(u, v, 42, 937);
            const isStone = agg.f1 < 0.34;
            const stoneShade = (agg.cellId - 0.5) * 34;
            const grit = (hash2(x, y, 941) - 0.5) * 12;

            const delta = binder + (isStone ? stoneShade + 12 : -6) + grit * 0.6;
            const h = (isStone ? 172 : 112) + stoneShade * 0.7 + grit;
            // Bitumen binder has subtle oily sheen; crushed aggregate is rougher
            const rough = isStone ? 242 : 206 + binder;
            const occ = isStone ? 246 : lerp(176, 232, smoothstep(0, 0.35, agg.edge));

            setPixel(y * size + x, br + delta, bg + delta, bb + delta, h, rough, occ);
          }
        }
      } else {
        // Shredded hardwood mulch / rich dark organic soil
        sobelStrength = 2.0;
        normalScale = 1.25;
        for (let y = 0; y < size; y++) {
          const v = y / size;
          for (let x = 0; x < size; x++) {
            const u = x / size;
            const chipA = periodicVoronoi(u, v, 18, 953);
            const chipB = periodicVoronoi(u * 0.5 + v * 0.5, v - u * 0.5, 22, 967);
            const chipMask = smoothstep(0.03, 0.16, Math.max(chipA.edge, chipB.edge));
            const fiber = (periodicNoise(u, v, 48, 14, 971) - 0.5) * 16;
            const tone = (chipA.cellId - 0.5) * 28;

            const r = lerp(br * 0.52, br + tone + fiber, chipMask);
            const g = lerp(bg * 0.5, bg + tone * 0.85 + fiber * 0.8, chipMask);
            const b = lerp(bb * 0.48, bb + tone * 0.7 + fiber * 0.65, chipMask);
            const h = lerp(58, 178 + tone * 0.7 + fiber, chipMask);
            const rough = lerp(252, 232 + (chipB.cellId - 0.5) * 20, chipMask);
            const occ = lerp(124, 246, chipMask);

            setPixel(y * size + x, r, g, b, h, rough, occ);
          }
        }
      }
      break;
    }

    case "foliage": {
      sobelStrength = 1.95;
      normalScale = 1.15;
      for (let y = 0; y < size; y++) {
        const v = y / size;
        for (let x = 0; x < size; x++) {
          const u = x / size;
          const layer1 = periodicVoronoi(u, v, 16, 1009);
          const layer2 = periodicVoronoi(u + 0.37, v + 0.23, 24, 1013);
          const canopy = periodicFbm(u, v, 5, 5, 3, 1019);

          const leaf1 = smoothstep(0.02, 0.22, layer1.edge);
          const leaf2 = smoothstep(0.02, 0.2, layer2.edge);
          const leaf = Math.max(leaf1 * 0.85, leaf2);
          const tone = (layer1.cellId - 0.5) * 26 + (canopy - 0.5) * 24;

          const r = br * (0.62 + 0.44 * leaf) + tone * 0.75;
          const g = bg * (0.6 + 0.48 * leaf) + tone * 1.1;
          const b = bb * (0.62 + 0.4 * leaf) + tone * 0.45;
          const h = 68 + leaf * 144 + (layer2.cellId - 0.5) * 24;
          // Sunlit leaf blades have subtle waxy cuticle sheen; interior canopy gaps are matte
          const rough = lerp(246, 184 + (layer1.cellId - 0.5) * 28, leaf);
          const occ = lerp(118, 252, leaf * (0.55 + 0.45 * canopy));

          setPixel(y * size + x, r, g, b, h, rough, occ);
        }
      }
      break;
    }

    case "insulation": {
      if (variant === "foam") {
        // A foam board: a smooth skin over cells too small to see.
        sobelStrength = 0.5;
        normalScale = 0.25;
        for (let y = 0; y < size; y++) {
          for (let x = 0; x < size; x++) {
            const u = x / size, v = y / size;
            const shade = (periodicNoise(u, v, 170, 170, 1129) - 0.5) * 5 + (periodicFbm(u, v, 5, 5, 3, 1123) - 0.5) * 7;
            setPixel(y * size + x, br + shade, bg + shade, bb + shade, 140 + shade * 1.5, 224 + shade, 254);
          }
        }
        break;
      }
      sobelStrength = 1.1;
      normalScale = 0.6;
      for (let y = 0; y < size; y++) {
        const v = y / size;
        for (let x = 0; x < size; x++) {
          const u = x / size;
          // Wool: short fibers every way, one over another, in soft tufts. Each direction turns over whole tiles, so there is no seam.
          const su = u + (periodicFbm(u, v, 9, 9, 2, 1103) - 0.5) * 0.05, sv = v + (periodicFbm(u, v, 9, 9, 2, 1109) - 0.5) * 0.05;
          let fiber = 0;
          for (const [m, n, seed] of FIBER_WAYS) {
            const turns = Math.hypot(m, n), strand = periodicNoise(m * su + n * sv, m * sv - n * su, 14 / turns, 250 / turns, seed);
            if (strand > fiber) fiber = Math.max(fiber, strand * (0.7 + 0.3 * periodicNoise(u, v, 13, 13, seed + 5)));
          }
          const tuft = periodicFbm(u, v, 12, 12, 4, 1117) - 0.5, cast = periodicFbm(u, v, 3, 3, 2, 1151) - 0.5;
          const lit = smoothstep(0.4, 1, fiber);
          // Light goes into wool and comes out paler: gaps between tufts darken it more than the fibers do.
          const delta = (lit - 0.5) * 17 + tuft * 78 + cast * 18;
          setPixel(y * size + x, br + delta, bg + delta, bb + delta * 0.95, 112 + lit * 20 + tuft * 190, 246 + lit * 6, 214 + lit * 28 + tuft * 40);
        }
      }
      break;
    }

    default: {
      for (let i = 0; i < count; i++) {
        setPixel(i, br, bg, bb, 128, 224, 255);
      }
      break;
    }
  }

  return { albedo, height, roughness, ao, sobelStrength, normalScale };
}

/** One pattern to paint: `size` pixels each way. */
export interface PatternJob {
  readonly pattern: MaterialPattern;
  readonly variant: PatternVariant;
  readonly rgb: readonly [number, number, number];
  readonly size: number;
}

/** A painted pattern, ready for a texture: each is RGBA, `size` pixels each way. */
export interface PaintedPattern {
  readonly albedo: Uint8ClampedArray<ArrayBuffer>;
  readonly normal: Uint8ClampedArray<ArrayBuffer>;
  readonly roughness: Uint8ClampedArray<ArrayBuffer>;
  readonly ao: Uint8ClampedArray<ArrayBuffer>;
}

function grayToRgba(gray: Uint8Array): Uint8ClampedArray<ArrayBuffer> {
  const rgba = new Uint8ClampedArray(gray.length * 4);
  for (let i = 0; i < gray.length; i++) {
    const p = i * 4;
    rgba[p] = rgba[p + 1] = rgba[p + 2] = gray[i] ?? 0;
    rgba[p + 3] = 255;
  }
  return rgba;
}

export function paintPattern({ pattern, variant, rgb, size }: PatternJob): PaintedPattern {
  const { albedo, height, roughness, ao, sobelStrength } = synthesizePatternBuffers(pattern, variant, rgb, size);
  return { albedo, normal: heightFieldToNormalRgba(height, size, sobelStrength), roughness: grayToRgba(roughness), ao: grayToRgba(ao) };
}

/** How strongly light turns on a pattern's relief. Known without painting it. */
export const patternRelief = (pattern: MaterialPattern, variant: PatternVariant): number =>
  synthesizePatternBuffers(pattern, variant, [0, 0, 0], 0).normalScale;
