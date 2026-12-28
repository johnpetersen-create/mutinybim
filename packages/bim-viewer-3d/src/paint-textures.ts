import * as THREE from "three";
import { checkPicture, contentKey, laidWhole, PAINT_LAYERS, paintPictures, type MaterialDef, type MaterialTextureMaps, type PaintLayer, type Painting, type PictureRef } from "@permitzip/bim-kernel";
import { smallerCutouts } from "./cutout-levels";
import { getDeviceBudgets } from "./device-profile";
import { drawPainting, drawWithPictures } from "./paint-draw";

/**
 * Paintings as textures. One is drawn once for its content and shared by every
 * material that shows it, so what a scene pays grows with the different
 * paintings in it, never with the parts that wear them. A frame pays nothing.
 */

/** Reads a picture's file from the host that keeps it. Rejects in words a person can act on. `signal` says the wait is over, so stop. */
export type PictureReader = (ref: PictureRef, signal: AbortSignal) => Promise<Uint8Array>;

/** The plain edge around a painting laid once: what a side it isn't on reads. */
const EDGE_PX = 4;
const UV_UNIT_MM = 1500;
/** Below this a painting is no longer worth looking at. */
const SMALLEST_SCALE = 1 / 8;
/**
 * The most of the machine's room one painting of a figure may take, by what it
 * says, so several figures fit. Bumps and shine drawn half as fine are hardly
 * seen where colors are, nor is the color of what a cut-out gives the outline.
 */
const FIGURE_SHARE: Partial<Record<MapLayer | "inside", number>> = { color: 1 / 11, normal: 1 / 22, shine: 1 / 22, inside: 1 / 60 };
/** Paintings that wait for their pictures at once, so also the files being read and, but for a mark that repeats several, the pictures unpacked. */
const DRAWING_AT_ONCE = 4;
/** How long a picture may take to come. One that never does then gives its place to the next painting. */
const WAIT_SECONDS = 30;
/** Files kept as they came, for the next painting that shows the same picture. */
const KEPT_BYTES = 32 * 1024 * 1024;

interface Entry {
  readonly texture: THREE.CanvasTexture;
  readonly pixels: number;
  users: number;
}

interface PictureFileState {
  /** The file, checked. Rejects in words. */
  readonly file: Promise<{ readonly bytes: Uint8Array; readonly mime: string; readonly widthPx: number; readonly heightPx: number }>;
  size: number;
  /** How many paintings had been made when it couldn't be had. Those wait for it no more; a later one asks again. */
  failedAt: number | null;
}

/** What a layer is over: the material's own colour or roughness, no relief, no light. */
function ground(layer: PaintLayer, def: MaterialDef): string {
  if (layer === "color") return def.color;
  if (layer === "relief") return "#808080";
  if (layer === "glow") return "#000000";
  if (layer === "normal") return "#8080ff";
  // Rough and not metal, so nothing gleams before its picture has come.
  if (layer === "shine") return "#00ff00";
  const level = Math.round((def.roughness ?? 0.7) * 255).toString(16).padStart(2, "0");
  return `#${level}${level}${level}`;
}

/** `cutout`: how much of the surface the color painting covers, white where all of it. */
type MapLayer = PaintLayer | "cutout";
export type PaintMaps = Partial<Record<MapLayer, THREE.Texture>>;

/** The scale and turn a repeated painting's texture needs on `uv`, which counts 1500 mm. A side left out keeps the painting's own proportions. */
function tileOf(textures: MaterialTextureMaps, painting: Painting): { readonly x: number; readonly y: number; readonly turn: number } {
  const shape = painting.width / painting.height;
  const width = textures.tileWidthMm ?? (textures.tileHeightMm === undefined ? UV_UNIT_MM : textures.tileHeightMm * shape);
  const height = textures.tileHeightMm ?? width / shape;
  return { x: UV_UNIT_MM / width, y: UV_UNIT_MM / height, turn: ((textures.rotationDeg ?? 0) * Math.PI) / 180 };
}

/** How a painting lies: repeated so, or whole, with a plain edge or over again past it. */
type Laid = ReturnType<typeof tileOf> | "once" | "wrap";

/** The mean of what is painted, each pixel for as much as it covers. */
function meanColor({ data }: ImageData): string {
  const sum = [0, 0, 0];
  let covered = 0;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3] ?? 0;
    covered += a;
    for (let k = 0; k < 3; k++) sum[k] = (sum[k] ?? 0) + (data[i + k] ?? 0) * a;
  }
  return `#${sum.map((v) => Math.round(covered > 0 ? v / covered : 0).toString(16).padStart(2, "0")).join("")}`;
}

/** Each pixel as gray as `level` says. */
function gray({ data }: ImageData, level: Uint8ClampedArray): void {
  for (let i = 0; i < level.length; i++) {
    data.fill(level[i] ?? 0, i * 4, i * 4 + 3);
    data[i * 4 + 3] = 255;
  }
}

/** Turns a height painting into the way light falls on it. */
export type ReliefToNormal = (height: Uint8Array, width: number, rows: number) => Uint8ClampedArray;

/** The file, or a refusal once it has taken too long, whether or not the host heeds the signal. */
async function withinTime(read: PictureReader, ref: PictureRef): Promise<Uint8Array> {
  const over = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`it took longer than ${WAIT_SECONDS} seconds to come`));
      over.abort();
    }, WAIT_SECONDS * 1000);
  });
  try {
    return await Promise.race([read(ref, over.signal), tooLong]);
  } finally {
    clearTimeout(timer);
  }
}

export class PaintTextures {
  private readonly entries = new Map<string, Entry>();
  private readonly files = new Map<string, PictureFileState>();
  private readonly said = new Set<string>();
  private readonly waiting: (() => Promise<void>)[] = [];
  private drawing = 0;
  private made = 0;
  private held = 0;

  /**
   * `problem` is told once for each picture that can't be had; the paintings
   * that use it show their other marks over the material's colour, and the
   * next one made asks for it again.
   */
  constructor(private readonly read: PictureReader | undefined, private readonly changed: () => void, private readonly problem: (ref: PictureRef, why: string) => void) {}

  /** Painted pixels on the graphics card now. */
  get pixels(): number {
    return this.held;
  }

  /** Whether more is held than the machine should keep, so materials no longer drawn should be disposed. */
  overLimit(): boolean {
    return this.held > getDeviceBudgets().viewer3dPaintPixelsMax;
  }

  /** The material's paintings as textures, held until `owner` is disposed. Empty where there is no canvas. */
  maps(def: MaterialDef, owner: THREE.Material, toNormal: ReliefToNormal): PaintMaps {
    const { textures } = def;
    const paint = textures?.paint;
    if (!paint || typeof document === "undefined") return {};
    const maps: PaintMaps = {};
    const cut = textures.cutout;
    const layers: readonly MapLayer[] = cut !== undefined ? [...PAINT_LAYERS, "cutout"] : PAINT_LAYERS;
    for (const layer of layers) {
      const painting = paint[layer === "cutout" ? "color" : layer];
      if (!painting) continue;
      const base = layer === "cutout" ? String(cut) : ground(layer, def);
      const tile = laidWhole(textures.fit) ? null : tileOf(textures, painting);
      const laid: Laid = tile ?? (textures.fit === "wrap" ? "wrap" : "once");
      // What lies under the clear parts of a cut one is a color of its own, so no edge shows the material's.
      const spread = cut !== undefined && layer === "color";
      const key = [layer, tile ? [tile.x, tile.y, tile.turn].join() : laid, spread ? "spread" : base, contentKey(painting)].join("|");
      const entry = this.entries.get(key) ?? this.make(key, layer, painting, spread ? null : base, laid, toNormal, cut);
      if (!entry) continue;
      entry.users++;
      // A material may be disposed more than once. It lets go of this once.
      const letGo = () => {
        owner.removeEventListener("dispose", letGo);
        this.release(key, entry);
      };
      owner.addEventListener("dispose", letGo);
      maps[layer] = entry.texture;
    }
    return maps;
  }

  private release(key: string, entry: Entry): void {
    // Once this is disposed it holds nothing, whatever still lets go.
    if (--entry.users > 0 || this.entries.get(key) !== entry) return;
    this.entries.delete(key);
    this.held -= entry.pixels;
    // The canvas is left whole: a mesh still drawing with a disposed material has its texture sent again.
    entry.texture.dispose();
  }

  /** `base`: what is under it. Null: the mean of what is painted. `cut`: the least cover that shows, for the cut-out layer. */
  private make(key: string, layer: MapLayer, painting: Painting, base: string | null, laid: Laid, toNormal: ReliefToNormal, cut = 0.5): Entry | null {
    const tile = typeof laid === "string" ? null : laid;
    // Marks are shapes, not pixels: when the scene holds a lot, the next ones are drawn smaller.
    const budget = getDeviceBudgets().viewer3dPaintPixelsMax;
    const most = budget * ((laid === "wrap" ? FIGURE_SHARE[base === null ? "inside" : layer] : undefined) ?? 1);
    let scale = 1;
    const pixels = () => painting.width * painting.height * scale * scale;
    while (scale > SMALLEST_SCALE && (pixels() > most || this.held + pixels() > budget)) scale /= 2;
    const edge = laid === "once" ? EDGE_PX : 0;
    const width = Math.max(1, Math.round(painting.width * scale)), height = Math.max(1, Math.round(painting.height * scale));
    /** A clear canvas to draw the marks on. Null where there is none to be had. */
    const sheet = () => {
      const canvas = document.createElement("canvas");
      canvas.width = width + edge * 2;
      canvas.height = height + edge * 2;
      const ctx = canvas.getContext("2d", { willReadFrequently: layer === "relief" || layer === "cutout" || base === null });
      if (!ctx) return null;
      ctx.save();
      ctx.translate(edge, edge);
      return { canvas, ctx };
    };
    /** A cut-out in every size it is drawn at. The other layers have theirs made on the graphics card. */
    let sizes: ImageData[] = [];
    /** Puts the ground under the marks and turns a height into light. */
    const finish = ({ canvas, ctx }: NonNullable<ReturnType<typeof sheet>>) => {
      ctx.restore();
      if (layer === "cutout") {
        const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const cover = new Uint8ClampedArray(canvas.width * canvas.height);
        for (let i = 0; i < cover.length; i++) cover[i] = image.data[i * 4 + 3] ?? 0;
        gray(image, cover);
        ctx.putImageData(image, 0, 0);
        sizes = [image, ...smallerCutouts({ width: canvas.width, height: canvas.height, cover }, cut).map((level) => {
          const picture = ctx.createImageData(level.width, level.height);
          gray(picture, level.cover);
          return picture;
        })];
        return;
      }
      ctx.save();
      ctx.globalCompositeOperation = "destination-over";
      ctx.fillStyle = base ?? meanColor(ctx.getImageData(0, 0, canvas.width, canvas.height));
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.restore();
      if (layer !== "relief") return;
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const level = new Uint8Array(canvas.width * canvas.height);
      for (let i = 0; i < level.length; i++) level[i] = image.data[i * 4] ?? 0;
      image.data.set(toNormal(level, canvas.width, canvas.height));
      ctx.putImageData(image, 0, 0);
    };

    const first = sheet();
    if (!first) return null;
    drawPainting(first.ctx, painting, scale);
    finish(first);
    const { canvas } = first;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = layer === "color" || layer === "glow" ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    texture.anisotropy = 8;
    texture.mipmaps = sizes;
    if (tile) {
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.RepeatWrapping;
      texture.repeat.set(tile.x, tile.y);
      texture.rotation = tile.turn;
    } else {
      texture.channel = 1;
      if (laid === "wrap") texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      texture.repeat.set(width / canvas.width, height / canvas.height);
      texture.offset.set(edge / canvas.width, edge / canvas.height);
    }
    const entry: Entry = { texture, pixels: canvas.width * canvas.height, users: 0 };
    this.entries.set(key, entry);
    this.held += entry.pixels;
    const order = ++this.made;
    if (paintPictures({ color: painting }).length > 0) {
      this.whenFree(async () => {
        const shown = () => this.entries.get(key) === entry;
        // Drawn on a sheet of its own, so what shows meanwhile is whole.
        const next = shown() ? sheet() : null;
        if (!next) return;
        await drawWithPictures(next.ctx, painting, async (mark) => (shown() ? this.picture(mark.picture, mark.width * scale, mark.height * scale, order, texture.colorSpace === THREE.NoColorSpace && layer !== "cutout") : null), scale);
        if (!shown()) return;
        finish(next);
        texture.image = next.canvas;
        texture.mipmaps = sizes;
        texture.needsUpdate = true;
        this.changed();
      });
    }
    this.changed();
    return entry;
  }

  /** Runs `draw` when fewer than the most are running, in the order asked. */
  private whenFree(draw: () => Promise<void>): void {
    this.waiting.push(draw);
    this.drawNext();
  }

  private drawNext(): void {
    const next = this.drawing < DRAWING_AT_ONCE ? this.waiting.shift() : undefined;
    if (!next) return;
    this.drawing++;
    next().catch((err: unknown) => console.error("[paint-textures] a painting's pictures couldn't be drawn", err)).finally(() => {
      this.drawing--;
      this.drawNext();
    });
  }

  /** `numbers`: its colors stand for something else, so the browser mustn't correct them. A picture unpacked no larger than the `width` by `height` canvas pixels it is drawn at, for its caller to close; null when it can't be had. */
  private async picture(ref: PictureRef, width: number, height: number, order: number, numbers: boolean): Promise<ImageBitmap | null> {
    const key = `${ref.fileId}|${ref.contentHash}`;
    let state = this.files.get(key);
    if (state && state.failedAt !== null && order > state.failedAt) state = undefined;
    if (!state) this.files.set(key, (state = { file: this.load(ref), size: 0, failedAt: null }));
    try {
      const { bytes, mime, widthPx, heightPx } = await state.file;
      state.size = bytes.length;
      this.forgetFiles(key, state);
      const w = Math.min(widthPx, Math.max(1, Math.ceil(width))), h = Math.min(heightPx, Math.max(1, Math.ceil(height)));
      return await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: mime }), {
        ...(w < widthPx || h < heightPx ? { resizeWidth: w, resizeHeight: h, resizeQuality: "high" as const } : {}),
        ...(numbers ? { colorSpaceConversion: "none" as const } : {}),
      });
    } catch (err) {
      state.failedAt ??= this.made;
      if (!this.said.has(key)) {
        this.said.add(key);
        this.problem(ref, err instanceof Error ? err.message : String(err));
      }
      return null;
    }
  }

  /** The file just used goes to the back of the line; those at the front go while more is kept than should be. */
  private forgetFiles(key: string, state: PictureFileState): void {
    if (this.files.delete(key)) this.files.set(key, state);
    let kept = 0;
    for (const { size } of this.files.values()) kept += size;
    for (const [oldest, { size }] of this.files) {
      if (kept <= KEPT_BYTES) return;
      if (size === 0) continue;
      this.files.delete(oldest);
      kept -= size;
    }
  }

  private async load(ref: PictureRef): Promise<{ readonly bytes: Uint8Array; readonly mime: string; readonly widthPx: number; readonly heightPx: number }> {
    if (!this.read) throw new Error("this app keeps no pictures");
    const bytes = await withinTime(this.read, ref);
    const file = await checkPicture(ref, bytes);
    if ("problem" in file) throw new Error(file.problem);
    return { bytes, ...file };
  }

  dispose(): void {
    for (const { texture } of this.entries.values()) texture.dispose();
    this.entries.clear();
    this.files.clear();
    this.waiting.length = 0;
    this.held = 0;
  }
}
