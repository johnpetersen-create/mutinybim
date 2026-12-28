import * as THREE from "three";
import type { MaterialDef, MaterialTextureMaps } from "@permitzip/bim-kernel";
import { getDeviceBudgets } from "./device-profile";
import { TUFT_LIGHT, TuftMaterial, coverWith, topWith } from "./tufts";

/**
 * The pictures a material names by address (`MaterialTextureMaps`). A file is
 * fetched once and is on the graphics card once, however many materials wear
 * it and at whatever tile size. A material keeps the pattern it was drawn with
 * until every picture it names has come, and for good if one can't be had.
 */

/** What one unit of a box UV measures (`ensureBoxUVs`). */
export const UV_UNIT_MM = 1500;
/** An exported picture waits this long for files still on their way. */
const SETTLE_SECONDS = 10;

const SAFE_TEXTURE_URI_RE =
  /^(?:https:\/\/[^\s]+|\/[^\s]+|data:image\/(?:png|jpeg|jpg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+)$/;

export const PICTURE_SLOTS = ["albedo", "normal", "roughness", "ao", "metalness", "emissive", "bump"] as const satisfies readonly (keyof MaterialTextureMaps)[];
type Slot = (typeof PICTURE_SLOTS)[number];

/** `color`: the light a color picture gives off on average, as the graphics card averages it from afar. `level`: the average of a gray one. */
interface Mean {
  readonly color: THREE.Color;
  readonly level: number;
}

interface Picture {
  readonly source: Promise<THREE.Source<HTMLImageElement>>;
  users: number;
}

const PICTURES = new Map<string, Picture>();
const means = new WeakMap<THREE.Source<HTMLImageElement>, Mean | null>();
const coming = new Set<Promise<void>>();
const said = new Set<string>();

async function load(uri: string): Promise<THREE.Source<HTMLImageElement>> {
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.src = uri;
  // Unpacked off the main thread, so a walk doesn't stop for it.
  await image.decode();
  const source = new THREE.Source(image);
  source.needsUpdate = true;
  return source;
}

function hold(uri: string): Picture {
  let picture = PICTURES.get(uri);
  if (!picture) PICTURES.set(uri, (picture = { source: load(uri), users: 0 }));
  picture.users++;
  return picture;
}

function release(uri: string, picture: Picture): void {
  if (--picture.users === 0 && PICTURES.get(uri) === picture) PICTURES.delete(uri);
}

/** Null where the picture can't be read. */
function meanOf(source: THREE.Source<HTMLImageElement>): Mean | null {
  const known = means.get(source);
  if (known !== undefined) return known;
  let mean: Mean | null = null;
  // Shrinking averages the stored values, not light, so a small copy would make a contrasty finish too bright.
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (ctx) {
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source.data, 0, 0, size, size);
    const { data } = ctx.getImageData(0, 0, size, size);
    const sum = new THREE.Color(0), pixel = new THREE.Color();
    let level = 0, all = 0;
    for (let i = 0; i < data.length; i += 4) {
      // What is cut out of a picture gives off no light.
      const part = (data[i + 3] ?? 255) / 255;
      sum.add(pixel.setRGB((data[i] ?? 0) / 255, (data[i + 1] ?? 0) / 255, (data[i + 2] ?? 0) / 255, THREE.SRGBColorSpace).multiplyScalar(part));
      level += ((data[i + 1] ?? 0) / 255) * part;
      all += part;
    }
    mean = { color: sum.multiplyScalar(1 / Math.max(all, 1)), level: level / Math.max(all, 1) };
  }
  means.set(source, mean);
  return mean;
}

const sizeMm = (v: number | undefined): number => (v !== undefined && Number.isFinite(v) && v > 0 ? v : UV_UNIT_MM);

function textureOf(source: THREE.Source<HTMLImageElement>, slot: Slot, textures: MaterialTextureMaps): THREE.Texture {
  const texture = new THREE.Texture();
  texture.source = source;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = slot === "albedo" || slot === "emissive" ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  texture.anisotropy = 8;
  texture.repeat.set(UV_UNIT_MM / sizeMm(textures.tileWidthMm), UV_UNIT_MM / sizeMm(textures.tileHeightMm));
  if (textures.rotationDeg !== undefined && Number.isFinite(textures.rotationDeg)) {
    texture.center.set(0.5, 0.5);
    texture.rotation = (textures.rotationDeg * Math.PI) / 180;
  }
  // `needsUpdate` would send the shared picture to the graphics card again for each material that wears it.
  texture.version = 1;
  return texture;
}

/** What `textures`' painting has in place of each picture. */
function coveredBy(textures: MaterialTextureMaps): Partial<Record<Slot, unknown>> {
  const { paint } = textures;
  return { albedo: paint?.color, normal: paint?.relief, bump: paint?.relief ?? textures.normal, roughness: paint?.roughness, emissive: paint?.glow };
}

/** The pictures `textures` names, but for the ones its painting covers. */
function named(textures: MaterialTextureMaps): (readonly [Slot, string])[] {
  const covered = coveredBy(textures);
  return PICTURE_SLOTS.flatMap((slot) => {
    const uri = textures[slot];
    return uri !== undefined && !covered[slot] && SAFE_TEXTURE_URI_RE.test(uri) ? [[slot, uri] as const] : [];
  });
}

/** What a scan's pixels are multiplied by so that on average they give off the finish's own color. Plain white where it can't be read. */
function tintOf(source: THREE.Source<HTMLImageElement>, color: THREE.Color): THREE.Color {
  const seen = meanOf(source)?.color;
  if (!seen) return new THREE.Color(0xffffff);
  return new THREE.Color(color.r / Math.max(seen.r, 1e-3), color.g / Math.max(seen.g, 1e-3), color.b / Math.max(seen.b, 1e-3));
}

const scanColor = (textures: MaterialTextureMaps, look: PictureLook): THREE.Color => new THREE.Color(textures.scanColor ?? look.color);

function putOn(mat: THREE.MeshStandardMaterial, matDef: MaterialDef, textures: MaterialTextureMaps, sources: ReadonlyMap<Slot, THREE.Source<HTMLImageElement>>, look: PictureLook): THREE.Texture[] {
  const own: Partial<Record<Slot, THREE.Texture>> = {};
  for (const [slot, source] of sources) own[slot] = textureOf(source, slot, textures);
  const albedo = sources.get("albedo");
  if (textures.scan) {
    // A scan is the whole surface but for what is painted on it: nothing of the drawn one shows through, or stays on the graphics card behind it.
    const painted = coveredBy(textures);
    for (const [map, slot] of [["map", "albedo"], ["normalMap", "normal"], ["bumpMap", "normal"], ["roughnessMap", "roughness"]] as const) {
      if (painted[slot]) continue;
      mat[map]?.dispose();
      mat[map] = null;
    }
    const rough = sources.get("roughness");
    if (!painted.roughness) mat.roughness = look.roughness / Math.max((rough && meanOf(rough)?.level) ?? 1, 0.05);
  }
  if (albedo && own.albedo) {
    mat.map = own.albedo;
    mat.color.set(0xffffff);
    if (textures.scan) mat.userData.mapTint = mat.color.copy(tintOf(albedo, scanColor(textures, look))).toArray();
  }
  if (own.normal) {
    mat.normalMap = own.normal;
    mat.normalScale.setScalar(textures.normalScale ?? 1);
  }
  if (own.bump) {
    mat.bumpMap = own.bump;
    mat.bumpScale = 0.012;
  }
  if (own.roughness) mat.roughnessMap = own.roughness;
  if (own.ao) {
    mat.aoMap = own.ao;
    mat.aoMapIntensity = 0.65;
  }
  if (own.metalness) mat.metalnessMap = own.metalness;
  if (own.emissive) {
    mat.emissiveMap = own.emissive;
    if (!matDef.emissive) mat.emissive.set(0xffffff);
    mat.emissiveIntensity = matDef.emissiveIntensity ?? 1;
  }
  mat.needsUpdate = true;
  return Object.values(own);
}

/** The bodies `mat` is on are covered with the picture. `mat` itself stays as it is, for whatever draws a body bare. */
function cover(mat: THREE.MeshStandardMaterial, matDef: MaterialDef, textures: MaterialTextureMaps, source: THREE.Source<HTMLImageElement>, look: PictureLook): THREE.Texture[] {
  const map = textureOf(source, "albedo", {});
  map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping;
  const material = new TuftMaterial({ map, color: tintOf(source, scanColor(textures, look)).multiplyScalar(TUFT_LIGHT), roughness: look.roughness });
  material.name = matDef.id;
  mat.addEventListener("dispose", () => { material.dispose(); });
  const stem = textures.tufts?.stem;
  coverWith(mat, { material, width: sizeMm(textures.tileWidthMm) / 1000, height: sizeMm(textures.tileHeightMm) / 1000, ...(stem !== undefined ? { stem } : {}) });
  return [map];
}

/** What the material looks like without its pictures. */
export interface PictureLook {
  readonly color: number;
  readonly roughness: number;
  readonly realistic: boolean;
}

/**
 * Puts `matDef`'s pictures on `mat` once they have all come, then calls
 * `changed`. A scan (`MaterialTextureMaps.scan`) is only for a Realistic view
 * on a graphics card with room for it. Does nothing without a browser.
 */
export function wearPictures(mat: THREE.MeshStandardMaterial, matDef: MaterialDef, look: PictureLook, changed?: () => void): void {
  const { textures } = matDef;
  if (!textures || typeof document === "undefined" || typeof Image === "undefined") return;
  if (textures.scan && (!look.realistic || !getDeviceBudgets().realPictures)) return;
  if (textures.scan && textures.topped !== undefined) topWith(mat, textures.topped);
  const pictures = named(textures).map(([slot, uri]) => ({ slot, uri, picture: hold(uri) }));
  if (pictures.length === 0) return;
  mat.userData.wearsPictures = true;

  let own: THREE.Texture[] | null = [];
  const letGo = () => {
    mat.removeEventListener("dispose", letGo);
    for (const { uri, picture } of pictures) release(uri, picture);
    for (const texture of own ?? []) texture.dispose();
    own = null;
  };
  mat.addEventListener("dispose", letGo);

  const come = Promise.all(pictures.map(async ({ slot, uri, picture }) => {
    try {
      return [slot, await picture.source] as const;
    } catch (err) {
      if (!said.has(uri)) console.warn("[bim-viewer-3d] a material's picture didn't load, so its drawn pattern stays", { material: matDef.id, uri: uri.slice(0, 200), err });
      said.add(uri);
      return null;
    }
  })).then((all) => {
    if (own === null) return;
    const sources = new Map(all.filter((one) => one !== null));
    if (sources.size < all.length) return;
    const albedo = sources.get("albedo");
    own = textures.tufts && albedo ? cover(mat, matDef, textures, albedo, look) : putOn(mat, matDef, textures, sources, look);
    changed?.();
  }).finally(() => { coming.delete(come); });
  coming.add(come);
}

/** Whether `mat` wears pictures or is waiting for them, so what it is on must be laid at real size from the start. */
export const wearsPictures = (mat: THREE.Material): boolean => mat.userData.wearsPictures === true;

/** Resolves once no picture is on its way, so an exported image has them, or after ten seconds. */
export async function picturesSettled(): Promise<void> {
  if (coming.size === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const over = new Promise<void>((resolve) => { timer = setTimeout(resolve, SETTLE_SECONDS * 1000); });
  await Promise.race([Promise.allSettled(coming), over]);
  clearTimeout(timer);
}
