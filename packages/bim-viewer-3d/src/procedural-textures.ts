import * as THREE from "three";
import { isMesh } from "./scene-objects";
import type { MaterialPattern } from "@permitzip/bim-kernel";
import { boardUVs, chance } from "./board-grain";
import { getDeviceBudgets } from "./device-profile";

/**
 * Deterministic, zero-asset procedural PBR texture maps (`map` + `bumpMap`)
 * for architectural and building materials. Generated once per (pattern, color)
 * on an offscreen HTMLCanvasElement. A pattern lasts as long as a material
 * draws with it. Unused ones are kept for reuse up to a limit, oldest out
 * first, so long multi-model sessions never accumulate GPU/canvas backing
 * stores indefinitely.
 * Safe in headless/Node environments (returns null when `document` is absent).
 */

export interface ProceduralMaps {
  readonly map: THREE.CanvasTexture;
  readonly bumpMap: THREE.CanvasTexture;
  readonly bumpScale: number;
}

const CACHE = new Map<string, ProceduralMaps | null>();
/** How many materials, not yet disposed, draw with each pattern. */
const USES = new WeakMap<ProceduralMaps, number>();

/** A tile material laid as half-round roof courses (barrel, mission or Spanish tile), not a flat grid. */
export const BARREL_TILE_ID = /(barrel|mission|spanish)[_ -]?(roof[_ -]?)?tile|clay[_ -]barrel/i;


function disposeProceduralMaps(maps: ProceduralMaps | null): void {
  if (!maps) return;
  for (const tex of [maps.map, maps.bumpMap]) {
    const img = tex.image as HTMLCanvasElement | undefined;
    tex.dispose();
    if (img && typeof img.width === "number" && typeof img.height === "number") {
      img.width = 0;
      img.height = 0;
    }
  }
}

/** Patterns kept before unused ones are released. Those in use are never released, even past it. */
function patternLimit(): number {
  return getDeviceBudgets().tier === "constrained" ? 32 : 64;
}

/** Release unused patterns, oldest first, until at most `limit` are left or the rest are in use. */
function releaseUnusedPatterns(limit: number, keep?: ProceduralMaps): void {
  if (CACHE.size <= limit) return;
  for (const [key, maps] of CACHE) {
    if (maps && (maps === keep || USES.has(maps))) continue;
    CACHE.delete(key);
    disposeProceduralMaps(maps);
    if (CACHE.size <= limit) return;
  }
}

/** Keep a pattern's images until `material`, which draws with them, is disposed. */
export function holdProceduralMaps(maps: ProceduralMaps, material: THREE.Material): void {
  USES.set(maps, (USES.get(maps) ?? 0) + 1);
  const release = () => {
    material.removeEventListener("dispose", release);
    const left = (USES.get(maps) ?? 1) - 1;
    if (left > 0) USES.set(maps, left);
    else USES.delete(maps);
    releaseUnusedPatterns(patternLimit());
  };
  material.addEventListener("dispose", release);
}

/** More patterns are kept than the limit allows, so materials that are no longer drawn should be disposed. */
export function proceduralPatternsOverLimit(): boolean {
  return CACHE.size > patternLimit();
}

/** Release every pattern that no material draws with. */
export function clearProceduralTextureCache(): void {
  releaseUnusedPatterns(0);
}

function hexToRgb(hex: string): [number, number, number] {
  const digits = /^#([0-9a-fA-F]{6})$/.exec(hex)?.[1];
  if (digits === undefined) return [210, 206, 198];
  const n = parseInt(digits, 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function clamp(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function rgbCss(r: number, g: number, b: number, delta = 0): string {
  return `rgb(${clamp(r + delta)},${clamp(g + delta)},${clamp(b + delta)})`;
}

/** Simple deterministic hash PRNG in [0, 1). */
function hash2(x: number, y: number, seed = 1337): number {
  let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
  h = ((h ^ (h >> 13)) * 1274126177) | 0;
  return ((h ^ (h >> 16)) >>> 0) / 4294967296;
}

function makeCanvas(size: number): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  return c;
}

function wrapTexture(canvas: HTMLCanvasElement, srgb: boolean): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Write smooth fine-grain per-pixel noise into albedo + bump canvases (zero blocky artifacts). */
function fillFineGrain(
  ac: CanvasRenderingContext2D,
  bc: CanvasRenderingContext2D,
  size: number,
  r: number,
  g: number,
  b: number,
  amp: number,
  bumpAmp: number,
  seed: number,
): void {
  const aImg = ac.createImageData(size, size);
  const bImg = bc.createImageData(size, size);
  const ad = aImg.data;
  const bd = bImg.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Smooth low-freq mottle + fine mineral grain
      const macro = Math.sin(x * 0.037 + seed) * Math.cos(y * 0.041 - seed) * (amp * 0.45);
      const micro = (hash2(x, y, seed) - 0.5) * amp;
      const d = macro + micro;
      const idx = (y * size + x) * 4;
      ad[idx] = clamp(r + d);
      ad[idx + 1] = clamp(g + d);
      ad[idx + 2] = clamp(b + d);
      ad[idx + 3] = 255;
      const bv = clamp(128 + d * bumpAmp);
      bd[idx] = bv;
      bd[idx + 1] = bv;
      bd[idx + 2] = bv;
      bd[idx + 3] = 255;
    }
  }
  ac.putImageData(aImg, 0, 0);
  bc.putImageData(bImg, 0, 0);
}

export function proceduralMaterialMaps(pattern: MaterialPattern | undefined, colorHex: string, materialId?: string): ProceduralMaps | null {
  if (!pattern || pattern === "solid" || pattern === "glass" || pattern === "water") return null;
  const isStandingSeam = pattern === "metal" && Boolean(materialId && /(standing|roof|cladding|zinc)/i.test(materialId));
  const isBarrelTile = pattern === "tile" && Boolean(materialId && BARREL_TILE_ID.test(materialId));
  const constrained = getDeviceBudgets().tier === "constrained";
  const size = constrained ? 256 : 512;
  const key = `${pattern}:${isStandingSeam ? "seam" : isBarrelTile ? "barrel" : "flat"}:${colorHex.toLowerCase()}:${size}`;
  if (CACHE.has(key)) {
    const existing = CACHE.get(key) ?? null;
    // Touch LRU order.
    CACHE.delete(key);
    CACHE.set(key, existing);
    return existing;
  }

  const albedo = makeCanvas(size);
  const bump = makeCanvas(size);
  if (!albedo || !bump) {
    CACHE.set(key, null);
    return null;
  }
  const ac = albedo.getContext("2d");
  const bc = bump.getContext("2d");
  if (!ac || !bc) {
    CACHE.set(key, null);
    return null;
  }

  const [r, g, b] = hexToRgb(colorHex);
  ac.fillStyle = rgbCss(r, g, b);
  ac.fillRect(0, 0, size, size);
  bc.fillStyle = "rgb(134,134,134)";
  bc.fillRect(0, 0, size, size);

  let bumpScale = 0.008;

  switch (pattern) {
    case "brick": {
      bumpScale = 0.018;
      // Soft recessed warm-grey architectural mortar bed
      ac.fillStyle = rgbCss(r * 0.4 + 108, g * 0.4 + 106, b * 0.4 + 102);
      ac.fillRect(0, 0, size, size);
      bc.fillStyle = "rgb(68,68,68)";
      bc.fillRect(0, 0, size, size);
      const rows = 16;
      const cols = 6;
      const rh = size / rows;
      const cw = size / cols;
      const mortar = 3.5;
      for (let row = 0; row < rows; row++) {
        const offset = (row % 2) * (cw / 2);
        for (let col = -1; col <= cols; col++) {
          const x = col * cw + offset + mortar / 2;
          const y = row * rh + mortar / 2;
          const w = cw - mortar;
          const h = rh - mortar;
          const tone = (hash2(col + 17, row + 5, 19) - 0.5) * 18;
          const warm = (hash2(col + 31, row + 11, 41) - 0.5) * 8;
          ac.fillStyle = rgbCss(r + warm, g + tone * 0.7, b + tone * 0.5, tone * 0.6);
          ac.fillRect(x, y, w, h);
          // Subtle top highlight + bottom shadow for crisp masonry depth
          ac.fillStyle = "rgba(255,255,255,0.06)";
          ac.fillRect(x, y, w, 2);
          ac.fillStyle = "rgba(0,0,0,0.09)";
          ac.fillRect(x, y + h - 2, w, 2);
          const bv = clamp(180 + tone * 0.6);
          bc.fillStyle = `rgb(${bv},${bv},${bv})`;
          bc.fillRect(x, y, w, h);
        }
      }
      break;
    }
    case "concrete": {
      bumpScale = 0.01;
      // Smooth architectural cast-in-place / board-formed concrete (zero blocky pixels)
      fillFineGrain(ac, bc, size, r, g, b, 10, 1.4, 29);
      // Crisp architectural formwork panel joints & subtle tie-rod cones
      ac.strokeStyle = "rgba(0,0,0,0.11)";
      ac.lineWidth = 1.5;
      bc.strokeStyle = "rgb(92,92,92)";
      bc.lineWidth = 2;
      for (let row = 0; row < 4; row++) {
        const y = row * (size / 4) + 0.5;
        ac.beginPath(); ac.moveTo(0, y); ac.lineTo(size, y); ac.stroke();
        bc.beginPath(); bc.moveTo(0, y); bc.lineTo(size, y); bc.stroke();
        // Subtle architectural form-tie dimples
        for (const tx of [size * 0.25, size * 0.75]) {
          const ty = y + size / 8;
          ac.fillStyle = "rgba(0,0,0,0.13)";
          ac.beginPath(); ac.arc(tx, ty, 3, 0, Math.PI * 2); ac.fill();
          bc.fillStyle = "rgb(82,82,82)";
          bc.beginPath(); bc.arc(tx, ty, 3.5, 0, Math.PI * 2); bc.fill();
        }
      }
      ac.beginPath(); ac.moveTo(size * 0.5, 0); ac.lineTo(size * 0.5, size); ac.stroke();
      break;
    }
    case "gypsum": {
      bumpScale = 0.003;
      // Ultra-clean matte architectural stucco / painted gypsum plaster
      fillFineGrain(ac, bc, size, r, g, b, 5, 0.8, 53);
      break;
    }
    case "wood": {
      bumpScale = 0.014;
      // Refined architectural cedar/oak tongue-and-groove slats with realistic longitudinal grain
      const planks = 8;
      const ph = size / planks;
      const aImg = ac.createImageData(size, size);
      const bImg = bc.createImageData(size, size);
      const ad = aImg.data;
      const bd = bImg.data;
      for (let y = 0; y < size; y++) {
        const plank = Math.floor(y / ph);
        const localY = y - plank * ph;
        const plankTone = (hash2(plank, 3, 71) - 0.5) * 14;
        const isGroove = localY < 2.5 || localY > ph - 1.5;
        for (let x = 0; x < size; x++) {
          const idx = (y * size + x) * 4;
          if (isGroove) {
            ad[idx] = clamp(r - 48);
            ad[idx + 1] = clamp(g - 44);
            ad[idx + 2] = clamp(b - 38);
            ad[idx + 3] = 255;
            bd[idx] = 62; bd[idx + 1] = 62; bd[idx + 2] = 62; bd[idx + 3] = 255;
            continue;
          }
          const fiber = Math.sin((localY * 0.55 + Math.sin(x * 0.025 + plank * 2.3) * 3.2)) * 5.5
            + (hash2(x >> 2, y, 83) - 0.5) * 5;
          const d = plankTone + fiber;
          ad[idx] = clamp(r + d);
          ad[idx + 1] = clamp(g + d * 0.88);
          ad[idx + 2] = clamp(b + d * 0.72);
          ad[idx + 3] = 255;
          const bv = clamp(142 + fiber * 2.2);
          bd[idx] = bv; bd[idx + 1] = bv; bd[idx + 2] = bv; bd[idx + 3] = 255;
        }
      }
      ac.putImageData(aImg, 0, 0);
      bc.putImageData(bImg, 0, 0);
      break;
    }
    case "metal": {
      if (isStandingSeam) {
        bumpScale = 0.016;
        // Architectural standing-seam zinc/metal roof cladding with raised seam ribs
        fillFineGrain(ac, bc, size, r, g, b, 6, 0.8, 97);
        const panels = 6;
        const pw = size / panels;
        for (let i = 0; i < panels; i++) {
          const sx = i * pw;
          const grad = ac.createLinearGradient(sx, 0, sx + pw, 0);
          grad.addColorStop(0, "rgba(0,0,0,0.08)");
          grad.addColorStop(0.18, "rgba(255,255,255,0.05)");
          grad.addColorStop(0.85, "rgba(0,0,0,0.03)");
          grad.addColorStop(1, "rgba(0,0,0,0.12)");
          ac.fillStyle = grad;
          ac.fillRect(sx, 0, pw, size);
          ac.fillStyle = "rgba(255,255,255,0.16)";
          ac.fillRect(sx, 0, 3, size);
          ac.fillStyle = "rgba(0,0,0,0.34)";
          ac.fillRect(sx + 3, 0, 4, size);
          bc.fillStyle = "rgb(235,235,235)";
          bc.fillRect(sx, 0, 4, size);
          bc.fillStyle = "rgb(75,75,75)";
          bc.fillRect(sx + 4, 0, 3, size);
        }
      } else {
        // Clean brushed/satin galvanized & painted industrial sheet metal (equipment cabinets, ducts, panels)
        bumpScale = 0.006;
        const aImg = ac.createImageData(size, size);
        const bImg = bc.createImageData(size, size);
        const ad = aImg.data;
        const bd = bImg.data;
        for (let y = 0; y < size; y++) {
          const streak = (hash2(0, y, 211) - 0.5) * 9;
          for (let x = 0; x < size; x++) {
            const sheen = Math.sin((x / size) * Math.PI * 2) * 5;
            const micro = (hash2(x, y, 103) - 0.5) * 4;
            const d = streak * 0.65 + sheen + micro;
            const idx = (y * size + x) * 4;
            ad[idx] = clamp(r + d);
            ad[idx + 1] = clamp(g + d);
            ad[idx + 2] = clamp(b + d);
            ad[idx + 3] = 255;
            const bv = clamp(128 + streak * 1.4 + micro);
            bd[idx] = bv;
            bd[idx + 1] = bv;
            bd[idx + 2] = bv;
            bd[idx + 3] = 255;
          }
        }
        ac.putImageData(aImg, 0, 0);
        bc.putImageData(bImg, 0, 0);
        // Subtle recessed sheet-metal panel joint lines (2x2 clean cabinet grid, no roof ribs)
        ac.strokeStyle = "rgba(0,0,0,0.10)";
        ac.lineWidth = 1.5;
        bc.strokeStyle = "rgb(104,104,104)";
        bc.lineWidth = 1.5;
        for (const p of [0, size / 2]) {
          ac.beginPath(); ac.moveTo(p, 0); ac.lineTo(p, size); ac.stroke();
          ac.beginPath(); ac.moveTo(0, p); ac.lineTo(size, p); ac.stroke();
          bc.beginPath(); bc.moveTo(p, 0); bc.lineTo(p, size); bc.stroke();
          bc.beginPath(); bc.moveTo(0, p); bc.lineTo(size, p); bc.stroke();
        }
      }
      break;
    }
    case "tile": {
      if (isBarrelTile) {
        // Half-round clay roof courses: six barrels across, four courses down, a shadow under each course's butt.
        bumpScale = 0.02;
        const cols = 6;
        const rows = 4;
        const cw = size / cols;
        const rh = size / rows;
        for (let row = 0; row < rows; row++) {
          for (let col = 0; col < cols; col++) {
            const x0 = col * cw;
            const y0 = row * rh;
            const tone = (hash2(col + 3, row + 41, 811) - 0.5) * 30;
            const grad = ac.createLinearGradient(x0, 0, x0 + cw, 0);
            grad.addColorStop(0, rgbCss(r * 0.45, g * 0.45, b * 0.45));
            grad.addColorStop(0.18, rgbCss(r * 0.85, g * 0.85, b * 0.85, tone));
            grad.addColorStop(0.5, rgbCss(r * 1.06, g * 1.06, b * 1.06, tone));
            grad.addColorStop(0.82, rgbCss(r * 0.85, g * 0.85, b * 0.85, tone));
            grad.addColorStop(1, rgbCss(r * 0.45, g * 0.45, b * 0.45));
            ac.fillStyle = grad;
            ac.fillRect(x0, y0, cw, rh);
            const bgrad = bc.createLinearGradient(x0, 0, x0 + cw, 0);
            bgrad.addColorStop(0, "rgb(40,40,40)");
            bgrad.addColorStop(0.5, "rgb(230,230,230)");
            bgrad.addColorStop(1, "rgb(40,40,40)");
            bc.fillStyle = bgrad;
            bc.fillRect(x0, y0, cw, rh);
          }
          // The next course laps over this one: a soft shadow along its top edge.
          const shadow = ac.createLinearGradient(0, row * rh, 0, row * rh + rh * 0.12);
          shadow.addColorStop(0, "rgba(0,0,0,0.42)");
          shadow.addColorStop(1, "rgba(0,0,0,0)");
          ac.fillStyle = shadow;
          ac.fillRect(0, row * rh, size, rh * 0.12);
          bc.fillStyle = "rgba(30,30,30,0.6)";
          bc.fillRect(0, row * rh, size, 3);
        }
        break;
      }
      bumpScale = 0.012;
      // Single canonical acoustic ceiling / architectural tile cell (1x1 so UV scaling matches exact real-world grid dimensions!)
      fillFineGrain(ac, bc, size, r, g, b, 7, 1.1, 113);
      // Subtle acoustic mineral-fiber pinholes inside the tile
      for (let i = 0; i < 160; i++) {
        const px = Math.floor(hash2(i, 1, 317) * (size - 16)) + 8;
        const py = Math.floor(hash2(i, 2, 317) * (size - 16)) + 8;
        const rad = hash2(i, 3, 317) > 0.7 ? 1.4 : 0.9;
        ac.fillStyle = rgbCss(r, g, b, -14);
        ac.fillRect(px, py, rad, rad);
      }
      // Crisp perimeter T-bar runner / grout reveal (drawn half-width on each tile edge so tiled neighbors form a sharp joint)
      const edgeW = 6;
      ac.strokeStyle = rgbCss(r, g, b, -26);
      ac.lineWidth = edgeW;
      ac.strokeRect(0, 0, size, size);
      bc.strokeStyle = "rgb(72,72,72)";
      bc.lineWidth = edgeW;
      bc.strokeRect(0, 0, size, size);
      break;
    }
    default:
      break;
  }

  const maps: ProceduralMaps = {
    map: wrapTexture(albedo, true),
    bumpMap: wrapTexture(bump, false),
    bumpScale,
  };
  CACHE.set(key, maps);
  releaseUnusedPatterns(patternLimit(), maps);
  return maps;
}

/** Stamp exact world-space UVs onto a ceiling BufferGeometry matching its kernel CeilingGrid (1 UV unit = 1 tile). */
export function applyCeilingGridUVs(
  geometry: THREE.BufferGeometry,
  grid: { readonly spacingXMm: number; readonly spacingYMm: number; readonly origin?: { readonly x: number; readonly y: number }; readonly rotationDeg?: number },
): void {
  const pos = geometry.attributes.position;
  if (!pos) return;
  const wMm = Math.max(50, grid.spacingXMm);
  const lMm = Math.max(50, grid.spacingYMm);
  const ox = grid.origin?.x ?? 0;
  const oy = grid.origin?.y ?? 0;
  const rad = ((grid.rotationDeg ?? 0) * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const uvs = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    // Kernel (mm) from Three.js scene metres: kernelX = x * 1000, kernelY = -z * 1000.
    const dx = pos.getX(i) * 1000 - ox;
    const dy = -pos.getZ(i) * 1000 - oy;
    const lx = dx * c + dy * s;
    const ly = -dx * s + dy * c;
    uvs[i * 2] = lx / wMm;
    uvs[i * 2 + 1] = ly / lMm;
  }
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
}

/** Generate world-scale triplanar/box UVs (1 tile = 1.5 m) for any BufferGeometry missing `uv`. */
export function ensureBoxUVs(geometry: THREE.BufferGeometry, tileMetres = 1.5): void {
  if (geometry.attributes.uv) return;
  const pos = geometry.attributes.position;
  if (!pos) return;
  if (!geometry.attributes.normal) geometry.computeVertexNormals();
  const norm = geometry.attributes.normal;
  const uvs = new Float32Array(pos.count * 2);
  const inv = 1 / tileMetres;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const nx = norm ? Math.abs(norm.getX(i)) : 0;
    const ny = norm ? Math.abs(norm.getY(i)) : 1;
    const nz = norm ? Math.abs(norm.getZ(i)) : 0;
    if (ny >= nx && ny >= nz) {
      uvs[i * 2] = x * inv;
      uvs[i * 2 + 1] = z * inv;
    } else if (nx >= nz) {
      uvs[i * 2] = z * inv;
      uvs[i * 2 + 1] = y * inv;
    } else {
      uvs[i * 2] = x * inv;
      uvs[i * 2 + 1] = y * inv;
    }
  }
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
}

/**
 * Lays a box or a pipe (`THREE.BoxGeometry`, `THREE.CylinderGeometry`) at real
 * size, as `ensureBoxUVs` does other shapes. three.js gives them one picture
 * over each whole side, however large it is.
 */
export function layPrimitiveAtRealSize(geometry: THREE.BufferGeometry, tileMetres = 1.5): void {
  if (!(geometry instanceof THREE.CylinderGeometry)) {
    geometry.deleteAttribute("uv");
    ensureBoxUVs(geometry, tileMetres);
    return;
  }
  const { attributes: { uv, normal } } = geometry;
  if (!uv || !normal) return;
  const { radiusTop, height } = geometry.parameters;
  for (let i = 0; i < uv.count; i++) {
    const end = Math.abs(normal.getY(i)) > 0.5;
    uv.setXY(i, uv.getX(i) * (end ? 2 : 2 * Math.PI) * radiusTop / tileMetres, uv.getY(i) * (end ? 2 * radiusTop : height) / tileMetres);
  }
}

/**
 * A copy of any mesh laid at real size, each triangle by the way it faces.
 * On a top the picture's up runs along the mesh's longer side, so a table's
 * grain follows its length. `scale` is the size the mesh is drawn at.
 */
export function laidAtRealSize(geometry: THREE.BufferGeometry, scale = 1, tileMetres = 1.5): THREE.BufferGeometry {
  const laid = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  const { position } = laid.attributes;
  if (!position) return laid;
  laid.computeBoundingBox();
  const size = laid.boundingBox?.getSize(new THREE.Vector3()) ?? new THREE.Vector3();
  const longX = size.x > size.z;
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const uvs = new Float32Array(position.count * 2);
  const per = scale / tileMetres;
  for (let i = 0; i + 2 < position.count; i += 3) {
    a.fromBufferAttribute(position, i);
    b.fromBufferAttribute(position, i + 1).sub(a);
    c.fromBufferAttribute(position, i + 2).sub(a);
    const n = b.cross(c);
    const [nx, ny, nz] = [Math.abs(n.x), Math.abs(n.y), Math.abs(n.z)];
    const top = ny >= nx && ny >= nz;
    for (let k = i; k < i + 3; k++) {
      const [x, y, z] = [position.getX(k), position.getY(k), position.getZ(k)];
      uvs[k * 2] = per * (top ? (longX ? z : x) : nx >= nz ? z : x);
      uvs[k * 2 + 1] = per * (top ? (longX ? x : z) : y);
    }
  }
  laid.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  return laid;
}

/** Lays wood on a shape board by board (`boardUVs`). A pipe is one board, with its grain along it already. */
export function layBoards(geometry: THREE.BufferGeometry, seed: number): void {
  const { position, normal, uv } = geometry.attributes;
  if (geometry instanceof THREE.CylinderGeometry) {
    if (uv) for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) + chance(seed, 0), uv.getY(i) + chance(seed, 1));
    return;
  }
  if (!position || !normal) return;
  const index = geometry.index?.array ?? Uint32Array.from({ length: position.count }, (_, i) => i);
  geometry.setAttribute("uv", new THREE.BufferAttribute(boardUVs({ positions: position.array, normals: normal.array, index }, seed), 2));
}

/** Apply per-element/type UV scale, offset, and rotation (degrees) in-place on a BufferGeometry's `uv` attribute. */
export function applyMaterialUvTransform(
  geometry: THREE.BufferGeometry,
  uv: {
    readonly scaleU: number;
    readonly scaleV: number;
    readonly offsetU: number;
    readonly offsetV: number;
    readonly rotationDeg: number;
  },
): void {
  const attr = geometry.attributes.uv;
  if (!attr) return;
  const rad = (uv.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  for (let i = 0; i < attr.count; i++) {
    const u0 = attr.getX(i);
    const v0 = attr.getY(i);
    const ru = u0 * cos - v0 * sin;
    const rv = u0 * sin + v0 * cos;
    attr.setXY(i, ru * uv.scaleU + uv.offsetU, rv * uv.scaleV + uv.offsetV);
  }
  attr.needsUpdate = true;
}

  /** Inflate a geometry outward along triangle face normals by `offsetM` meters so hover/selection overlays never z-fight with batched meshes. */
  export function inflateAlongNormals(geometry: THREE.BufferGeometry, offsetM = 0.002): THREE.BufferGeometry {
    const nonIndexed = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    const pos = nonIndexed.getAttribute("position");
    if (!pos) return nonIndexed;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const ab = new THREE.Vector3();
    const ac = new THREE.Vector3();
    const n = new THREE.Vector3();
    for (let i = 0; i + 2 < pos.count; i += 3) {
      a.fromBufferAttribute(pos, i);
      b.fromBufferAttribute(pos, i + 1);
      c.fromBufferAttribute(pos, i + 2);
      ab.subVectors(b, a);
      ac.subVectors(c, a);
      n.crossVectors(ab, ac);
      const len = n.length();
      if (len < 1e-10) continue;
      n.multiplyScalar(offsetM / len);
      pos.setXYZ(i, a.x + n.x, a.y + n.y, a.z + n.z);
      pos.setXYZ(i + 1, b.x + n.x, b.y + n.y, b.z + n.z);
      pos.setXYZ(i + 2, c.x + n.x, c.y + n.y, c.z + n.z);
    }
    pos.needsUpdate = true;
    nonIndexed.computeVertexNormals();
    return nonIndexed;
  }

const ENV_RENDER_TARGETS = new WeakMap<THREE.Texture, THREE.WebGLRenderTarget>();

function disposeEnvScene(envScene: THREE.Scene): void {
  envScene.traverse((obj) => {
    if (isMesh(obj)) {
      obj.geometry.dispose();
      if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
      else obj.material.dispose();
    }
  });
  envScene.clear();
}

/** Dispose both the PMREM render target FBO and texture created by `buildStudioEnvironment`/`buildMoodEnvironment`. */
export function disposeEnvironmentTexture(tex: THREE.Texture | null | undefined): void {
  if (!tex) return;
  const rt = ENV_RENDER_TARGETS.get(tex);
  if (rt) {
    ENV_RENDER_TARGETS.delete(tex);
    rt.dispose();
  } else {
    tex.dispose();
  }
}

function studioEnvironmentScene(): THREE.Scene {
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0xcde0f2);
  // Sky zenith dome
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(24, 24, 16),
    new THREE.MeshBasicMaterial({ color: 0xb7d4ee, side: THREE.BackSide }),
  );
  envScene.add(sky);
  // Bright crisp architectural horizon band (gives glass curtain walls realistic horizon reflection)
  const horizon = new THREE.Mesh(
    new THREE.CylinderGeometry(21, 21, 10, 24, 1, true),
    new THREE.MeshBasicMaterial({ color: 0xf4f7fb, side: THREE.BackSide }),
  );
  horizon.position.y = 1.5;
  envScene.add(horizon);
  // Warm sunlit softbox panel
  const sunPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(16, 16),
    new THREE.MeshBasicMaterial({ color: 0xfff6e5, side: THREE.DoubleSide }),
  );
  sunPanel.position.set(12, 14, 9);
  sunPanel.lookAt(0, 0, 0);
  envScene.add(sunPanel);
  // Cool opposite sky fill bounce
  const coolPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(14, 10),
    new THREE.MeshBasicMaterial({ color: 0xdceafb, side: THREE.DoubleSide }),
  );
  coolPanel.position.set(-14, 8, -10);
  coolPanel.lookAt(0, 0, 0);
  envScene.add(coolPanel);
  // Warm neutral architectural ground bounce
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(40, 40),
    new THREE.MeshBasicMaterial({ color: 0x9aa0a6, side: THREE.DoubleSide }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -4;
  envScene.add(ground);
  return envScene;
}

/** Build a rich architectural daylight studio environment texture for authentic glass & metal reflections. */
export function buildStudioEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture | null {
  return bakeEnvironment(renderer, studioEnvironmentScene, 0.035);
}

/** Build a tailored PMREM reflection environment for day, evening twilight, or night scenes. */
export function buildMoodEnvironment(
  renderer: THREE.WebGLRenderer,
  mood: "day" | "evening" | "night",
): THREE.Texture | null {
  if (mood === "day") return buildStudioEnvironment(renderer);
  return bakeEnvironment(renderer, () => moodEnvironmentScene(mood), 0.05);
}

function moodEnvironmentScene(mood: "day" | "evening" | "night"): THREE.Scene {
  if (mood === "day") return studioEnvironmentScene();
  const envScene = new THREE.Scene();
  const isEvening = mood === "evening";
  envScene.background = new THREE.Color(isEvening ? 0x1e2c44 : 0x0b1220);
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(24, 24, 16),
    new THREE.MeshBasicMaterial({ color: isEvening ? 0x223454 : 0x0c1424, side: THREE.BackSide }),
  );
  envScene.add(sky);
  const horizon = new THREE.Mesh(
    new THREE.CylinderGeometry(21, 21, 8, 24, 1, true),
    new THREE.MeshBasicMaterial({ color: isEvening ? 0x5c4b5e : 0x162238, side: THREE.BackSide }),
  );
  horizon.position.y = 1.2;
  envScene.add(horizon);
  if (isEvening) {
    // Low warm sunset horizon glow for dusk glass reflections
    const duskPanel = new THREE.Mesh(
      new THREE.PlaneGeometry(18, 9),
      new THREE.MeshBasicMaterial({ color: 0xd97d4c, side: THREE.DoubleSide }),
    );
    duskPanel.position.set(-16, 4, 2);
    duskPanel.lookAt(0, 0, 0);
    envScene.add(duskPanel);
  }
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(40, 40),
    new THREE.MeshBasicMaterial({ color: isEvening ? 0x1a1f2b : 0x0a0d14, side: THREE.DoubleSide }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -4;
  envScene.add(ground);
  return envScene;
}

function bakeEnvironment(renderer: THREE.WebGLRenderer, make: () => THREE.Scene, blur: number): THREE.Texture | null {
  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = make();
    const rt = pmrem.fromScene(envScene, blur);
    disposeEnvScene(envScene);
    pmrem.dispose();
    ENV_RENDER_TARGETS.set(rt.texture, rt);
    return rt.texture;
  } catch {
    return null;
  }
}

/** The light an environment throws on a surface facing straight up, and on one facing straight down (linear RGB). */
export interface EnvironmentLight {
  readonly up: THREE.Color;
  readonly down: THREE.Color;
}

const ENVIRONMENT_LIGHT = new Map<"day" | "evening" | "night", EnvironmentLight>();
/** Directions looked in, spread evenly over the sphere. */
const ENVIRONMENT_LIGHT_SAMPLES = 256;

/**
 * What `buildMoodEnvironment`'s picture lights a surface with, measured from the
 * same scene without a GPU. A view that draws without that picture gives this
 * back through its sky light, so it isn't darker for the lack of it.
 * Worked out once per mood: 256 rays against at most five shapes.
 */
export function environmentLight(mood: "day" | "evening" | "night"): EnvironmentLight {
  const known = ENVIRONMENT_LIGHT.get(mood);
  if (known) return known;
  const scene = moodEnvironmentScene(mood);
  scene.updateMatrixWorld(true);
  const ray = new THREE.Raycaster();
  const dir = new THREE.Vector3();
  const seen = new THREE.Color();
  const up = new THREE.Color(0, 0, 0);
  const down = new THREE.Color(0, 0, 0);
  for (let i = 0; i < ENVIRONMENT_LIGHT_SAMPLES; i++) {
    const y = 1 - (2 * (i + 0.5)) / ENVIRONMENT_LIGHT_SAMPLES;
    const around = i * Math.PI * (3 - Math.sqrt(5));
    const flat = Math.sqrt(1 - y * y);
    ray.set(scene.position, dir.set(Math.cos(around) * flat, y, Math.sin(around) * flat));
    const hit = ray.intersectObjects(scene.children, false)[0];
    const material = hit && (hit.object as THREE.Mesh).material;
    seen.copy(material instanceof THREE.MeshBasicMaterial ? material.color : (scene.background as THREE.Color));
    // Each direction stands for 4π / samples of the sphere, weighted by how squarely it falls on the surface.
    (y > 0 ? up : down).add(seen.multiplyScalar((Math.abs(y) * 4 * Math.PI) / ENVIRONMENT_LIGHT_SAMPLES));
  }
  disposeEnvScene(scene);
  const light = { up, down };
  ENVIRONMENT_LIGHT.set(mood, light);
  return light;
}
