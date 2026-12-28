import { z } from "zod";
import { matchesContentDigest } from "../authorship/canonical";
import { sha384Digest } from "../authorship/sha384";
import { canonicalJson } from "../canonical";
import { readPictureFile, type PictureFile } from "../picture-bytes";

/**
 * What is drawn on a surface: a painting is a sheet of `width` by `height`
 * and a list of marks, the first at the back. The marks are kept in the
 * record, so a painting syncs, undoes and travels with whatever holds it, can
 * be opened and drawn on again, and is sharp at any size. A script writes
 * one, a person draws one, and a photograph is one with a single `picture`
 * mark, so every surface is read and drawn one way.
 *
 * - x runs right and y down from the top left corner. One unit is one pixel
 *   of the texture made from it.
 * - Where nothing is drawn, or an `erase` mark has been, the material's own
 *   colour shows.
 * - A picture's bytes are never in the record, and neither is an address: the
 *   host keeps the file under an id, and the mark pins its content digest
 *   (`checkPicture`). A host without the file leaves that mark out.
 *
 * The kernel says what a painting is. It never rasterizes one.
 */

/** Peers that store and draw paintings on materials (`MaterialTextureMaps.paint`). */
export const MATERIALS_PAINT_FEATURE = "materials:paint_1";
/** Peers that also know the layers `normal` and `shine`, and `cutout`. */
export const MATERIALS_PAINT_2_FEATURE = "materials:paint_2";

/**
 * The most one painting holds. `coords` and `marks` bound what a record adds
 * to every copy of the model. `maxSide` bounds its pixels, and `drawn` the
 * work of drawing it once, with each repeat and speckle counted. `covered` is how
 * often its marks may cover the whole sheet between them.
 */
export const PAINT_LIMITS = { minSide: 8, maxSide: 2048, marks: 2000, coords: 30_000, drawn: 100_000, covered: 100, pictures: 8 } as const;

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Give a colour as #rrggbb");
const at = z.number().finite().min(-8192).max(8192);
const length = z.number().finite().positive().max(8192);
const turn = z.number().finite().min(-360).max(360);

/** One colour, or an even change from one to another across the mark. 0 degrees runs left to right, 90 top to bottom. */
const fillSchema = z.union([color, z.strictObject({ from: color, to: color, angleDeg: turn.optional() })]);
export type PaintFill = z.infer<typeof fillSchema>;

const look = {
  opacity: z.number().min(0).max(1).optional(),
};
const shape = {
  ...look,
  fill: fillSchema.optional(),
  stroke: color.optional(),
  strokeWidth: length.optional(),
  /** Takes away what is under it, so the material's colour shows. Its colours are not used. */
  erase: z.literal(true).optional(),
};

const rectMark = z.strictObject({ kind: z.literal("rect"), x: at, y: at, width: length, height: length, radius: z.number().min(0).max(4096).optional(), turnDeg: turn.optional(), ...shape });
/** `x`, `y` is its centre. */
const ellipseMark = z.strictObject({ kind: z.literal("ellipse"), x: at, y: at, rx: length, ry: length, turnDeg: turn.optional(), ...shape });
const pathMark = z.strictObject({
  kind: z.literal("path"),
  /** x, y, x, y, … One point is a dot. */
  points: z.array(at).min(2).max(PAINT_LIMITS.coords).refine((p) => p.length % 2 === 0, "Give an x and a y for every point"),
  closed: z.boolean().optional(),
  /** Curves through the points, as a brush does, in place of straight lines. */
  smooth: z.boolean().optional(),
  ...shape,
});
/** `x`, `y` is the middle of the line of text; `height` its letters' size. */
const textMark = z.strictObject({ kind: z.literal("text"), text: z.string().min(1).max(80), x: at, y: at, height: length, bold: z.boolean().optional(), turnDeg: turn.optional(), fill: color, ...look });
/** Dots thrown over a box, the same ones every time for the same seed: grain, wear, stone. */
const speckleMark = z.strictObject({
  kind: z.literal("speckle"), x: at, y: at, width: length, height: length,
  count: z.number().int().min(1).max(20_000), seed: z.number().int().min(0).max(2 ** 31),
  minSize: length, maxSize: length, colors: z.array(color).min(1).max(16), ...look,
});
/** A picture file, pinned so the surface never changes behind its owner's back. */
export const pictureRefSchema = z.strictObject({
  /** Where the host keeps the file. */
  fileId: z.string().min(1).max(200),
  contentHash: z.string().regex(/^(?:sha384:[a-f0-9]{96}|sha512:[a-f0-9]{128})$/, "Give the picture's digest as sha384:<96 hex> or sha512:<128 hex>"),
});
export type PictureRef = z.infer<typeof pictureRefSchema>;
const pictureMark = z.strictObject({ kind: z.literal("picture"), picture: pictureRefSchema, x: at, y: at, width: length, height: length, turnDeg: turn.optional(), ...look });

const simpleMarks = [rectMark, ellipseMark, pathMark, textMark, speckleMark, pictureMark] as const;
/** Its marks drawn again and again, `dx` right and `dy` down each time: a weave, a grille, a row of stitches. */
const repeatMark = z.strictObject({
  kind: z.literal("repeat"), marks: z.array(z.discriminatedUnion("kind", simpleMarks)).min(1).max(40),
  dx: at, dy: at, columns: z.number().int().min(1).max(1000), rows: z.number().int().min(1).max(1000),
});
/** Its marks drawn `count` times, turned evenly round a point: stitches along an edge, petals, a dial. */
const ringMark = z.strictObject({
  kind: z.literal("ring"), marks: z.array(z.discriminatedUnion("kind", simpleMarks)).min(1).max(40),
  x: at, y: at, count: z.number().int().min(2).max(2000), sweepDeg: turn.optional(),
});
export const paintMarkSchema = z.discriminatedUnion("kind", [...simpleMarks, repeatMark, ringMark]);
export type PaintMark = z.infer<typeof paintMarkSchema>;

export interface PaintingCost {
  readonly marks: number;
  readonly coords: number;
  readonly drawn: number;
  /** Pixels its marks fill, those under others counted too. */
  readonly filled: number;
  readonly pictures: number;
}

type SimpleMark = Exclude<PaintMark, { readonly marks: readonly PaintMark[] }>;

/** The most pixels one mark fills: the box its inside takes, never more than the sheet, and the length of its outline times the line's width. */
function markPixels(m: SimpleMark, sheet: number): number {
  const box = (w: number, h: number) => Math.min(Math.max(1, w * h), sheet);
  if (m.kind === "speckle") return m.count * box(m.maxSize, m.maxSize);
  if (m.kind === "picture") return box(m.width, m.height);
  if (m.kind === "text") return box(m.text.length * m.height, m.height);
  let w: number, h: number, outline: number;
  if (m.kind === "path") {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    outline = 0;
    const n = m.points.length;
    for (let i = 0; i + 1 < n; i += 2) {
      const x = m.points[i] ?? 0, y = m.points[i + 1] ?? 0;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
      if (i > 0) outline += Math.hypot(x - (m.points[i - 2] ?? 0), y - (m.points[i - 1] ?? 0));
    }
    if (m.closed) outline += Math.hypot((m.points[0] ?? 0) - (m.points[n - 2] ?? 0), (m.points[1] ?? 0) - (m.points[n - 1] ?? 0));
    w = x1 - x0;
    h = y1 - y0;
  } else {
    w = m.kind === "rect" ? m.width : m.rx * 2;
    h = m.kind === "rect" ? m.height : m.ry * 2;
    outline = 2 * (w + h);
  }
  const line = m.stroke !== undefined || m.strokeWidth !== undefined;
  const inside = m.fill !== undefined || !line ? box(w, h) : 0;
  // The edge of a path is walked even when nothing is drawn along it.
  if (!line) return inside + (m.kind === "path" ? outline : 0);
  const width = Math.max(1, m.strokeWidth ?? 1);
  return inside + (outline + width) * width;
}

/** What a painting takes to keep and to draw. Grows with its own marks. */
export function paintingCost(painting: Pick<Painting, "width" | "height" | "marks">): PaintingCost {
  const sheet = painting.width * painting.height;
  let marks = 0, coords = 0, drawn = 0, filled = 0, pictures = 0;
  const add = (list: readonly PaintMark[], times: number) => {
    for (const m of list) {
      marks++;
      if (m.kind === "picture") pictures++;
      if (m.kind === "repeat") add(m.marks, times * m.columns * m.rows);
      else if (m.kind === "ring") add(m.marks, times * m.count);
      else {
        if (m.kind === "path") coords += m.points.length;
        drawn += times * (m.kind === "speckle" ? m.count : m.kind === "path" ? Math.ceil(m.points.length / 2) : 1);
        filled += times * markPixels(m, sheet);
      }
    }
  };
  add(painting.marks, 1);
  return { marks, coords, drawn, filled, pictures };
}

const side = z.number().int().min(PAINT_LIMITS.minSide).max(PAINT_LIMITS.maxSide);
export const paintingSchema = z
  .strictObject({ width: side, height: side, marks: z.array(paintMarkSchema).min(1).max(PAINT_LIMITS.marks) })
  .superRefine((painting, ctx) => {
    const { filled, ...rest } = paintingCost(painting);
    const cost = { ...rest, covered: Math.ceil(filled / (painting.width * painting.height)) };
    for (const key of ["marks", "coords", "drawn", "covered", "pictures"] as const) {
      if (cost[key] <= PAINT_LIMITS[key]) continue;
      const what = { marks: "marks", coords: "coordinates in its paths", drawn: "things to draw, repeats and speckles counted", covered: "sheets' worth of marks, repeats counted", pictures: "pictures" }[key];
      ctx.addIssue({ code: "custom", message: `The painting has ${cost[key]} ${what}; the most is ${PAINT_LIMITS[key]}` });
    }
  });
export type Painting = z.infer<typeof paintingSchema>;

/**
 * The paintings on one material, each laid out alike:
 * - `color`: what is seen. Unpainted parts show the material's colour.
 * - `relief`: height, black low and white high, on a middle grey (`#808080`) surface.
 * - `roughness`: black polished, white matt.
 * - `glow`: light of its own, on black.
 *
 * Two hold what other programs export, instead of `relief` and `roughness`:
 * - `normal`: which way the surface faces, `#8080ff` straight out, green up.
 * - `shine`: green is roughness and blue is metal, each times the material's own.
 */
export const materialPaintSchema = z
  .strictObject({ color: paintingSchema.optional(), relief: paintingSchema.optional(), roughness: paintingSchema.optional(), glow: paintingSchema.optional(), normal: paintingSchema.optional(), shine: paintingSchema.optional() })
  .refine((p) => Object.values(p).some(Boolean), "Give at least one painting: color, relief, roughness, glow, normal or shine")
  .refine((p) => !p.relief || !p.normal, "Give relief or normal, not both: each says how the surface is raised")
  .refine((p) => !p.roughness || !p.shine, "Give roughness or shine, not both: shine has the roughness in its green");
export type MaterialPaint = z.infer<typeof materialPaintSchema>;
export const PAINT_LAYERS = ["color", "relief", "roughness", "glow", "normal", "shine"] as const;
export type PaintLayer = (typeof PAINT_LAYERS)[number];

/** Whether these textures hold something a peer with only `materials:paint_1` would lose. */
export function texturesNeedPaint2(textures: { readonly paint?: MaterialPaint | undefined; readonly cutout?: number | undefined; readonly fit?: PaintFit | undefined } | undefined): boolean {
  return textures?.fit === "wrap" || textures?.cutout !== undefined || textures?.paint?.normal !== undefined || textures?.paint?.shine !== undefined;
}

/**
 * `repeat`: at its real size, again and again. `once`: stretched to fit each side it is on.
 * `wrap`: as a surface from a file says where its picture goes, over again past the picture's edges.
 */
export const PAINT_FITS = ["repeat", "once", "wrap"] as const;
export type PaintFit = (typeof PAINT_FITS)[number];

/** Whether a paint is laid whole on what it covers, not by its real size. */
export function laidWhole(fit: PaintFit | undefined): boolean {
  return fit === "once" || fit === "wrap";
}

/** Every picture file a paint names. */
export function paintPictures(paint: MaterialPaint): PictureRef[] {
  const out: PictureRef[] = [];
  const add = (marks: readonly PaintMark[]) => {
    for (const m of marks) {
      if (m.kind === "picture") out.push(m.picture);
      else if ("marks" in m) add(m.marks);
    }
  };
  for (const layer of PAINT_LAYERS) add(paint[layer]?.marks ?? []);
  return out;
}

/** Whether bytes read from a host's store are the picture a mark pins, and one it is safe to decode. */
export async function checkPicture(ref: PictureRef, bytes: Uint8Array): Promise<PictureFile | { readonly problem: string }> {
  const file = readPictureFile(bytes);
  if ("problem" in file) return file;
  return (await matchesContentDigest(bytes, ref.contentHash)) ? file : { problem: "The file isn't the picture that was put here: its digest differs." };
}

/** What a library names a picture it keeps a copy of: only by its digest, so the name says nothing about where it came from. */
export const libraryPicture = (contentHash: string): PictureRef => ({ fileId: `library:${contentHash}`, contentHash });
/** Whether a picture is a library's copy, read from the library and not from the project. */
export const isLibraryPicture = (fileId: string): boolean => fileId.startsWith("library:");

/** The digest a library keeps its copy of this picture under, the picture itself when it comes along as it is, or null when it stays behind. */
export type PictureKept = (picture: PictureRef) => string | PictureRef | null;
const NONE_KEPT: PictureKept = () => null;

/** The paint less its picture files but those a library keeps, for a copy that leaves the project. Undefined when nothing is left on it. */
export function paintWithoutPictures(paint: MaterialPaint, keptBy: PictureKept = NONE_KEPT): MaterialPaint | undefined {
  if (paintPictures(paint).length === 0) return paint;
  const keep = <M extends PaintMark>(m: M): M[] => {
    if (m.kind !== "picture") return [m];
    const kept = keptBy(m.picture);
    return kept === null ? [] : [{ ...m, picture: typeof kept === "string" ? libraryPicture(kept) : kept }];
  };
  const kept = (marks: readonly PaintMark[]): PaintMark[] => marks.flatMap((m): PaintMark[] => {
    if (!("marks" in m)) return keep(m);
    const inner = m.marks.flatMap((n) => keep(n));
    return inner.length > 0 ? [{ ...m, marks: inner }] : [];
  });
  const out: { -readonly [K in PaintLayer]?: Painting } = {};
  for (const layer of PAINT_LAYERS) {
    const painting = paint[layer];
    const marks = painting ? kept(painting.marks) : [];
    if (painting && marks.length > 0) out[layer] = { ...painting, marks };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * A material's textures as a copy that leaves its project may have them: what
 * was drawn stays, and so do the pictures a library keeps; other picture files
 * go. Gives back the same object when it names none.
 */
export function texturesWithoutPictures<T extends { readonly paint?: MaterialPaint | undefined }>(textures: T, keptBy?: PictureKept): T {
  if (!textures.paint) return textures;
  const paint = paintWithoutPictures(textures.paint, keptBy);
  if (paint === textures.paint) return textures;
  const out: Record<string, unknown> = { ...textures, paint };
  // How a paint is laid says nothing without one.
  if (!paint) for (const key of ["paint", "fit", "faces"]) delete out[key];
  // Nor what is cut away, without the colors that say where.
  if (!paint?.color) delete out.cutout;
  return out as T;
}

const keys = new WeakMap<object, string>();

/** The same text for the same content, wherever it is stored: what a renderer keeps a drawn one under. Worked out once for each object. */
export function contentKey(value: object): string {
  let key = keys.get(value);
  if (key === undefined) keys.set(value, (key = sha384Digest(new TextEncoder().encode(canonicalJson(value))).slice(7, 39)));
  return key;
}
