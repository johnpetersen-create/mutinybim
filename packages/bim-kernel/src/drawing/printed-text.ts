import type { Vec2 } from "../types";
import type { Primitive, SheetScene } from "./sheet";
import { boxToPaper } from "../annotation/text-note";
import { estimateTextWidthMm } from "./table-blocks";

type TextPrim = Extract<Primitive, { kind: "text" }>;
/** `estimateTextWidthMm` carries a 6 % safety margin for wrapping; overlap uses the plain estimate. */
const WIDTH_MARGIN = 1.06;

/** Standard sheet faces use the same em size as the PDF writer's default Helvetica. */
export const STANDARD_SHEET_CAP_RATIO = 0.718;

/** Use the same family selection for Print Proof, review masks and standard PDF text. */
export function usesCourier(family?: string): boolean {
  return /courier|mono/i.test(family ?? "");
}

/** Embedded fallback text can honor CSS sans-serif. Existing standard text keeps its historical face and spacing. */
export function sheetTextFamily(family: string | undefined, source: "standard" | "fallback"): "mono" | "serif" | "sans" {
  if (usesCourier(family)) return "mono";
  const name = family ?? "";
  const requested = source === "fallback" ? name.replace(/sans[- ]?serif/gi, "") : name;
  return /times|serif|georgia/i.test(requested) ? "serif" : "sans";
}

/** Estimated width on paper of a text's letters, with no margin. */
export function printedTextWidthMm(text: string, size: number, bold = false): number {
  return estimateTextWidthMm(text, size, bold) / WIDTH_MARGIN;
}

/** Estimated paper box of a text primitive: glyph-width estimate by cap height, turned with the text. */
export function estimatedTextBox(t: Pick<TextPrim, "text" | "at" | "size" | "anchor" | "bold" | "rotate" | "vAlign" | "fontFamily">): Vec2[] {
  const estimated = printedTextWidthMm(t.text, t.size, t.bold === true);
  // Courier advances each glyph by 0.6 em. Keep the wider estimate for a
  // proportional fallback on screen, especially for wide capital letters.
  const w = usesCourier(t.fontFamily) ? Math.max(estimated, t.text.length * 0.6 * t.size / STANDARD_SHEET_CAP_RATIO) : estimated;
  const x0 = t.anchor === "start" ? 0 : t.anchor === "middle" ? -w / 2 : -w;
  const y0 = t.vAlign === "middle" ? -t.size / 2 : -t.size;
  const local: Vec2[] = [
    { x: x0, y: y0 },
    { x: x0 + w, y: y0 },
    { x: x0 + w, y: y0 + t.size },
    { x: x0, y: y0 + t.size },
  ];
  const rad = ((t.rotate ?? 0) * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return local.map((p) => ({ x: t.at.x + p.x * c - p.y * s, y: t.at.y + p.x * s + p.y * c }));
}

/** How far an opaque background reaches past its letters: beside them, above the capitals and below the baseline. */
export function textMaskReach(size: number): { readonly side: number; readonly above: number; readonly below: number } {
  const above = Math.max(0.32, size * 0.16);
  return { side: Math.max(0.45, size * 0.22), above, below: size * 0.24 + above };
}

/** What a text covers on paper: its letters, and its opaque background when it has one (level text only; turned text keeps its letters' box). */
export function printedTextBox(t: TextPrim): Vec2[] {
  const box = estimatedTextBox(t);
  if (!t.mask || !t.text || t.rotate) return box;
  const xs = box.map((p) => p.x);
  const ys = box.map((p) => p.y);
  const reach = textMaskReach(t.size);
  // The screen makes the background at least 0.64 of the text size a letter, which can run wider than the letters.
  const wider = Math.max(0, t.text.length * t.size * 0.64 - (Math.max(...xs) - Math.min(...xs)));
  const before = t.anchor === "start" ? 0 : t.anchor === "middle" ? wider / 2 : wider;
  const x0 = Math.min(...xs) - before - reach.side;
  const x1 = Math.max(...xs) + (wider - before) + reach.side;
  const y0 = Math.min(...ys) - reach.above;
  const y1 = Math.max(...ys) + reach.below;
  return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
}

type Box = { x0: number; y0: number; x1: number; y1: number };
type Overlap = (mask: Box) => boolean;

// An ink-only edit keeps the immutable printable scene. Index just that scene,
// never the model, and drop the index when the base scene leaves the cache.
const byScene = new WeakMap<SheetScene, Overlap>();

/** Paper-mm overlap for a review mask. Keep the frame and descenders clear too. */
export function printedTextOverlap(scene: SheetScene): Overlap {
  const cached = byScene.get(scene);
  if (cached) return cached;
  const bands: Box[][] = Array.from({ length: 64 }, () => []);
  const band = (y: number) => Math.max(0, Math.min(63, Math.floor(y * 64 / scene.paper.y)));
  function store(poly: readonly Vec2[], pad: number, clipId?: string) {
    const clip = clipId ? scene.clipRegions?.[clipId] : undefined;
    const x0 = Math.max(clip?.min.x ?? 0, Math.min(...poly.map(p => p.x)));
    const y0 = Math.max(clip?.min.y ?? 0, Math.min(...poly.map(p => p.y)));
    const x1 = Math.min(clip?.max.x ?? scene.paper.x, Math.max(...poly.map(p => p.x)));
    const y1 = Math.min(clip?.max.y ?? scene.paper.y, Math.max(...poly.map(p => p.y)));
    if (!(x0 < x1 && y0 < y1)) return;
    const b = { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad };
    for (let i = band(b.y0); i <= band(b.y1); i++) bands[i]?.push(b);
  }
  for (const p of scene.primitives) {
    if (p.kind === "text" && p.text.trim()) store(estimatedTextBox(p), 0.5 + p.size * 0.3, p.clipId);
  }
  for (const block of scene.textBlocks ?? []) {
    for (const line of block.layout.lines) {
      const { left, right, top, height } = line;
      if (right <= left || !line.pieces.some(p => p.text.trim())) continue;
      store([left, right].flatMap(x => [top, top + height].map(y => boxToPaper(block, { x, y }))), 0.5);
    }
  }
  const overlaps = (r: Box) => {
    for (let i = band(r.y0); i <= band(r.y1); i++) {
      const row = bands[i];
      if (!row) continue;
      for (const b of row) {
        if (r.x0 < b.x1 && b.x0 < r.x1 && r.y0 < b.y1 && b.y0 < r.y1) return true;
      }
    }
    return false;
  };
  byScene.set(scene, overlaps);
  return overlaps;
}
