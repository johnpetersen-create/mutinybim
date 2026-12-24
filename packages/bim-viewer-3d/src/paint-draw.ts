/** Draws a painting (`materials/painting.ts` in the kernel) on a canvas. Its cost is `paintingCost(...).drawn`. */
import type { PaintFill, Painting, PaintMark } from "@permitzip/bim-kernel";

/** A picture mark's file, loaded and checked, or null to leave it out. */
type PictureLookup = (mark: Extract<PaintMark, { kind: "picture" }>) => CanvasImageSource | null;

type Context = CanvasRenderingContext2D;

/** The same dots every time for the same seed (mulberry32). */
function dice(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A fill over a box centred on (cx, cy). A gradient reaches the box's corners whichever way it turns. */
function fillStyle(ctx: Context, fill: PaintFill, cx: number, cy: number, width: number, height: number): string | CanvasGradient {
  if (typeof fill === "string") return fill;
  const turn = ((fill.angleDeg ?? 0) * Math.PI) / 180;
  const x = Math.cos(turn), y = Math.sin(turn);
  const reach = (Math.abs(x) * width + Math.abs(y) * height) / 2;
  const gradient = ctx.createLinearGradient(cx - x * reach, cy - y * reach, cx + x * reach, cy + y * reach);
  gradient.addColorStop(0, fill.from);
  gradient.addColorStop(1, fill.to);
  return gradient;
}

function tracePath(ctx: Context, points: readonly number[], closed: boolean, smooth: boolean): void {
  const n = points.length / 2;
  const x = (i: number) => points[(i % n) * 2] ?? 0;
  const y = (i: number) => points[(i % n) * 2 + 1] ?? 0;
  if (!smooth || n < 3) {
    ctx.moveTo(x(0), y(0));
    for (let i = 1; i < n; i++) ctx.lineTo(x(i), y(i));
  } else {
    // A curve from the middle of each piece to the middle of the next, bending at the point between.
    const mid = (i: number) => [(x(i) + x(i + 1)) / 2, (y(i) + y(i + 1)) / 2] as const;
    if (closed) ctx.moveTo(...mid(0));
    else ctx.moveTo(x(0), y(0));
    for (let i = 1; i <= (closed ? n : n - 2); i++) ctx.quadraticCurveTo(x(i), y(i), ...mid(i));
    if (!closed) ctx.lineTo(x(n - 1), y(n - 1));
  }
  if (closed) ctx.closePath();
}

function boxOf(points: readonly number[]): readonly [cx: number, cy: number, width: number, height: number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i + 1 < points.length; i += 2) {
    const x = points[i] ?? 0, y = points[i + 1] ?? 0;
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  return [(x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0];
}

type Shape = Extract<PaintMark, { kind: "rect" | "ellipse" | "path" }>;

/** Fills and outlines the path traced on `ctx`. A shape with neither is filled, so an eraser needs no colour. */
function finish(ctx: Context, mark: Shape, box: readonly [number, number, number, number]): void {
  if (mark.erase) ctx.globalCompositeOperation = "destination-out";
  const line = mark.stroke ?? (mark.strokeWidth !== undefined ? "#000000" : undefined);
  const fill = mark.fill ?? (mark.erase && line === undefined ? "#000000" : undefined);
  if (fill !== undefined) {
    ctx.fillStyle = fillStyle(ctx, fill, ...box);
    ctx.fill();
  }
  if (line === undefined) return;
  ctx.strokeStyle = line;
  ctx.lineWidth = mark.strokeWidth ?? 1;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.stroke();
}

function drawMark(ctx: Context, mark: PaintMark, picture: PictureLookup): void {
  if (mark.kind === "repeat") {
    for (let row = 0; row < mark.rows; row++) {
      for (let column = 0; column < mark.columns; column++) {
        ctx.save();
        ctx.translate(column * mark.dx, row * mark.dy);
        for (const each of mark.marks) drawMark(ctx, each, picture);
        ctx.restore();
      }
    }
    return;
  }
  if (mark.kind === "ring") {
    for (let i = 0; i < mark.count; i++) {
      ctx.save();
      ctx.translate(mark.x, mark.y);
      ctx.rotate((((mark.sweepDeg ?? 360) * i) / mark.count) * (Math.PI / 180));
      ctx.translate(-mark.x, -mark.y);
      for (const each of mark.marks) drawMark(ctx, each, picture);
      ctx.restore();
    }
    return;
  }
  ctx.save();
  ctx.globalAlpha = mark.opacity ?? 1;
  const turn = (x: number, y: number, deg: number | undefined) => {
    ctx.translate(x, y);
    if (deg) ctx.rotate((deg * Math.PI) / 180);
  };
  switch (mark.kind) {
    case "rect":
      turn(mark.x + mark.width / 2, mark.y + mark.height / 2, mark.turnDeg);
      ctx.beginPath();
      ctx.roundRect(-mark.width / 2, -mark.height / 2, mark.width, mark.height, mark.radius ?? 0);
      finish(ctx, mark, [0, 0, mark.width, mark.height]);
      break;
    case "ellipse":
      turn(mark.x, mark.y, mark.turnDeg);
      ctx.beginPath();
      ctx.ellipse(0, 0, mark.rx, mark.ry, 0, 0, Math.PI * 2);
      finish(ctx, mark, [0, 0, mark.rx * 2, mark.ry * 2]);
      break;
    case "path": {
      ctx.beginPath();
      const [x, y] = mark.points;
      // One point: a dab as wide as the brush.
      if (mark.points.length === 2) ctx.arc(x ?? 0, y ?? 0, 0.01, 0, Math.PI * 2);
      else tracePath(ctx, mark.points, mark.closed ?? false, mark.smooth ?? false);
      finish(ctx, mark, boxOf(mark.points));
      break;
    }
    case "text":
      turn(mark.x, mark.y, mark.turnDeg);
      ctx.font = `${mark.bold ? "bold " : ""}${mark.height}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = mark.fill;
      ctx.fillText(mark.text, 0, 0);
      break;
    case "speckle": {
      const next = dice(mark.seed);
      for (let i = 0; i < mark.count; i++) {
        const x = mark.x + next() * mark.width, y = mark.y + next() * mark.height;
        const size = mark.minSize + next() * (mark.maxSize - mark.minSize);
        ctx.fillStyle = mark.colors[Math.floor(next() * mark.colors.length)] ?? "#000000";
        ctx.fillRect(x - size / 2, y - size / 2, size, size);
      }
      break;
    }
    case "picture": {
      const image = picture(mark);
      if (!image) break;
      turn(mark.x + mark.width / 2, mark.y + mark.height / 2, mark.turnDeg);
      ctx.drawImage(image, -mark.width / 2, -mark.height / 2, mark.width, mark.height);
      break;
    }
  }
  ctx.restore();
}

/** Runs `draw` with the sheet at `scale` canvas pixels to a unit, and nothing outside it. */
function onSheet(ctx: Context, painting: Painting, scale: number, draw: () => void): void {
  ctx.save();
  ctx.scale(scale, scale);
  ctx.beginPath();
  ctx.rect(0, 0, painting.width, painting.height);
  ctx.clip();
  draw();
  ctx.restore();
}

/** The painting's marks but its pictures, over nothing: what they leave bare stays clear. */
export function drawPainting(ctx: Context, painting: Painting, scale = 1): void {
  onSheet(ctx, painting, scale, () => {
    for (const mark of painting.marks) drawMark(ctx, mark, () => null);
  });
}

type PictureMark = Extract<PaintMark, { kind: "picture" }>;

/** The same with its pictures, each had when its turn comes and closed as soon as it is on the sheet, so a painting of many never holds them all. */
export async function drawWithPictures(ctx: Context, painting: Painting, picture: (mark: PictureMark) => Promise<ImageBitmap | null>, scale = 1): Promise<void> {
  for (const mark of painting.marks) {
    const inside = mark.kind === "picture" ? [mark] : "marks" in mark ? mark.marks.filter((m) => m.kind === "picture") : [];
    const images = new Map<PictureMark, ImageBitmap | null>();
    try {
      for (const each of inside) images.set(each, await picture(each));
      onSheet(ctx, painting, scale, () => drawMark(ctx, mark, (each) => images.get(each) ?? null));
    } finally {
      for (const image of images.values()) image?.close();
    }
  }
}
