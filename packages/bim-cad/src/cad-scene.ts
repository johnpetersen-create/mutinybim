import {
  AttachmentPointType,
  Circle,
  Color,
  Hatch,
  HatchBoundaryPath,
  HatchBoundaryPathPolyline,
  HatchPattern,
  ImageDisplayFlags,
  Insert,
  Line,
  LwPolyline,
  LwPolylineVertex,
  Transparency,
  Wipeout,
  XY,
  XYZ,
  type BlockRecord,
  type Entity,
} from "@node-projects/acad-ts";
import {
  clipPolygonToPieces,
  clipSegment,
  clipSegmentToPolygon,
  decomposePolygonConvex,
  fillGrey,
  lineWidthMm,
  resolveNote,
  TEXT_TONE_GREY,
  TONE_GREY,
  unitSystemOf,
  type ModelState,
  type Primitive,
  type SceneFont,
  type SheetClipRegion,
  type TextBlock,
  type Vec2,
} from "@permitzip/bim-kernel";
import { inkBox, meet, type Box } from "./cad-box";
import { cadDimension, type Measurement } from "./cad-dimensions";
import { cadLineWeight, type CadDrawing, type CadFace } from "./cad-drawing";
import { layerForPrimitive, LAYERS, type LayerSpec, type Unclaimed } from "./cad-layers";
import { repeatedSymbols } from "./cad-symbols";
import { cadNotes } from "./cad-notes";
import { cadText, maskedCadText } from "./cad-text";

/** What was written, for the export's summary and review. */
export interface CadCounts {
  entities: number;
  lines: number;
  circles: number;
  texts: number;
  fills: number;
  masks: number;
  dimensions: number;
  notes: number;
}

export const noCounts = (): CadCounts => ({ entities: 0, lines: 0, circles: 0, texts: 0, fills: 0, masks: 0, dimensions: 0, notes: 0 });

/** Where a set of printed primitives goes: a space of the document, and how paper maps into it. */
export interface CadPlace {
  readonly space: BlockRecord | null;
  readonly mapPt: (p: Vec2) => Vec2;
  /** Drawing units in one mm of the building. */
  readonly unitsPerMm: number;
  /** Times larger than on paper that things are drawn: 1 on the sheet itself. */
  readonly scale: number;
  /** Drawing units in one mm of paper. */
  readonly paperUnitsPerMm: number;
  /** Drawing units in one mm of a printed dash, as linetypes are defined. */
  readonly dashUnitsPerMm: number;
  readonly unclaimed: Unclaimed;
}

const WHITE = 0.995;
const ARC_STEPS = 48;

const polygonOf = (region: SheetClipRegion): readonly Vec2[] =>
  region.polygon ?? [region.min, { x: region.max.x, y: region.min.y }, region.max, { x: region.min.x, y: region.max.y }];

function clippedLines(a: Vec2, b: Vec2, region: SheetClipRegion | undefined): ReadonlyArray<readonly [Vec2, Vec2]> {
  if (!region) return [[a, b]];
  const boxed = clipSegment(a, b, region.min, region.max);
  if (!boxed) return [];
  return region.polygon ? clipSegmentToPolygon(boxed[0], boxed[1], region.polygon) : [boxed];
}

/** The parts of a path a clip region leaves, each unbroken. */
function clippedPaths(points: readonly Vec2[], region: SheetClipRegion): Vec2[][] {
  const paths: Vec2[][] = [];
  points.slice(1).forEach((to, i) => {
    for (const [a, b] of clippedLines(points[i] ?? to, to, region)) {
      const last = paths.at(-1);
      const end = last?.at(-1);
      if (last && end && Math.hypot(end.x - a.x, end.y - a.y) < 1e-9) last.push(b);
      else paths.push([a, b]);
    }
  });
  return paths;
}

const boxInside = (box: Box, region: SheetClipRegion) => !region.polygon && box.min.x >= region.min.x && box.max.x <= region.max.x && box.min.y >= region.min.y && box.max.y <= region.max.y;

function insideRegion(center: Vec2, r: number, region: SheetClipRegion): boolean {
  return !region.polygon && center.x - r >= region.min.x && center.x + r <= region.max.x && center.y - r >= region.min.y && center.y + r <= region.max.y;
}

const xyz = (p: Vec2) => new XYZ(p.x, p.y, 0);

function polyline(points: readonly Vec2[], mapPt: (p: Vec2) => Vec2, closed: boolean): LwPolyline {
  const poly = new LwPolyline();
  poly.isClosed = closed;
  for (const p of points) {
    const q = mapPt(p);
    poly.vertices.push(new LwPolylineVertex(new XY(q.x, q.y)));
  }
  return poly;
}

function solidFill(points: readonly Vec2[], mapPt: (p: Vec2) => Vec2): Hatch {
  const hatch = new Hatch();
  hatch.isSolid = true;
  hatch.pattern = HatchPattern.solid;
  const loop = new HatchBoundaryPathPolyline();
  loop.isClosed = true;
  for (const p of points) loop.vertices.push(xyz(mapPt(p)));
  const path = new HatchBoundaryPath();
  path.edges.push(loop);
  hatch.paths.push(path);
  return hatch;
}

/** How see-through CAD draws a print's opacity, up to the 90% it allows. Null when solid. */
function transparencyOf(opacity: number | undefined): Transparency | null {
  return opacity === undefined || opacity >= 1 ? null : new Transparency(Math.min(90, Math.round((1 - opacity) * 100)));
}

/** A white area as a mask that hides what is under it and shows the paper, where a white fill would show as a white patch on a dark screen. */
function maskOver(points: readonly Vec2[], mapPt: (p: Vec2) => Vec2): Wipeout | null {
  const q = points.map(mapPt);
  const min = { x: Math.min(...q.map((p) => p.x)), y: Math.min(...q.map((p) => p.y)) };
  const max = { x: Math.max(...q.map((p) => p.x)), y: Math.max(...q.map((p) => p.y)) };
  const size = Math.max(max.x - min.x, max.y - min.y);
  if (!(size > 1e-9)) return null;
  const mask = new Wipeout();
  mask.insertPoint = xyz(min);
  mask.uVector = new XYZ(size, 0, 0);
  mask.vVector = new XYZ(0, size, 0);
  mask.size = new XY(1, 1);
  mask.flags = ImageDisplayFlags.ShowImage | ImageDisplayFlags.ShowNotAlignedImage | ImageDisplayFlags.UseClippingBoundary;
  mask.clippingState = true;
  mask.clipType = 2;
  // The boundary is in the mask's own square, centred on zero with y down.
  const local = q.map((p) => new XY((p.x - min.x) / size - 0.5, 0.5 - (p.y - min.y) / size));
  mask.clipBoundaryVertices = [...local, ...local.slice(0, 1).map(({ x, y }) => new XY(x, y))];
  return mask;
}

const faceOf = (p: { readonly bold?: boolean; readonly italic?: boolean }): CadFace => (p.bold ? (p.italic ? "boldItalic" : "bold") : p.italic ? "italic" : "regular");

function noteOf(model: ModelState, block: TextBlock) {
  const item = model.elements[block.itemId];
  return item?.kind === "drawing_item" ? resolveNote(item, unitSystemOf(model)) : null;
}

/** Writes one place's primitives and notes, in the order they print. */
export class SceneWriter {
  constructor(
    private readonly model: ModelState,
    private readonly drawing: CadDrawing,
    private readonly regions: Readonly<Record<string, SheetClipRegion>>,
    readonly counts: CadCounts,
    /** The fonts a firm's title block names. */
    private readonly fonts: readonly SceneFont[] = [],
  ) {}

  write(primitives: readonly Primitive[], notes: readonly TextBlock[], place: CadPlace): void {
    const written = new Set<Measurement>();
    // Masked dimension text prints over the notes.
    const overNotes: (() => void)[] = [];
    const symbols = place.unclaimed === "view" ? repeatedSymbols(primitives, this.model, this.regions) : undefined;
    for (let i = 0; i < primitives.length; i++) {
      const prim = primitives[i];
      if (!prim) continue;
      const placement = symbols?.get(i);
      if (placement) {
        const { origin, length, symbol } = placement;
        const point = place.mapPt(origin);
        if (!symbol.block) {
          symbol.block = this.drawing.symbolBlock(symbol.layer.name);
          const local = (p: Vec2) => {
            const q = place.mapPt(p);
            return { x: q.x - point.x, y: q.y - point.y };
          };
          const inBlock = { ...place, space: symbol.block, mapPt: local };
          for (const mark of primitives.slice(i, i + length)) this.emit(this.entitiesFor(mark, inBlock), inBlock, symbol.layer);
        }
        const insert = new Insert(symbol.block);
        insert.insertPoint = xyz(point);
        this.emit([insert], place, symbol.layer);
        i += length - 1;
        continue;
      }
      const span = prim.source?.dimension;
      const raised = prim.kind === "text" && prim.aboveNotes === true;
      if (!span || ("kind" in span && span.kind === "arc_length" && !this.drawing.supportsArcDimensions)) {
        const draw = () => this.emit(this.entitiesFor(prim, place), place, layerForPrimitive(prim, this.model, place.unclaimed));
        if (raised) overNotes.push(draw);
        else draw();
      } else if (!written.has(span)) {
        written.add(span);
        // One dimension's primitives all hold the same span. A masked string prints all its words first, so they aren't always side by side.
        const own = [prim];
        for (let j = i + 1; j < primitives.length; j++) {
          const next = primitives[j];
          if (next?.source?.dimension === span) own.push(next);
          else if (!prim.noteId || next?.noteId !== prim.noteId) break;
        }
        const draw = () => this.dimension(span, own, place);
        if (raised) overNotes.push(draw);
        else draw();
      }
    }
    for (const note of notes) {
      const texts = cadNotes(note, noteOf(this.model, note), place.mapPt, place.paperUnitsPerMm * place.scale, this.drawing);
      this.emit(texts, place, note.sourceShape === "field_block" ? LAYERS.tables : LAYERS.notes);
      this.counts.notes += texts.length;
    }
    for (const draw of overNotes) draw();
  }

  private emit(entities: readonly Entity[], place: CadPlace, { name, aci }: LayerSpec): void {
    if (entities.length === 0) return;
    for (const entity of entities) this.drawing.add(place.space, entity, entity instanceof Wipeout ? this.drawing.layer(LAYERS.masks.name, LAYERS.masks.aci) : this.drawing.layer(name, aci));
    this.counts.entities += entities.length;
  }

  private dimension(span: Measurement, primitives: readonly Primitive[], place: CadPlace): void {
    const picture = primitives.flatMap((p) => this.entitiesFor(p, place, false));
    const at = { unitsPerMm: place.unitsPerMm, paperUnitsPerMm: place.paperUnitsPerMm, scale: place.scale };
    const dimension = cadDimension(span, picture, place.mapPt, at, this.drawing);
    dimension.attachmentPoint = AttachmentPointType.MiddleCenter;
    if (primitives[0] && "tone" in primitives[0] && primitives[0].tone && primitives[0].tone !== "ink") dimension.color = this.drawing.grey(TONE_GREY[primitives[0].tone]);
    this.emit([dimension], place, LAYERS.dimensions);
    this.counts.dimensions += 1;
  }

  private entitiesFor(prim: Primitive, place: CadPlace, counted = true): Entity[] {
    const { mapPt } = place;
    const sizeScale = place.paperUnitsPerMm * place.scale;
    const region = prim.clipId ? this.regions[prim.clipId] : undefined;
    const count = (key: keyof CadCounts, n: number) => {
      if (counted) this.counts[key] += n;
    };
    const pen = <E extends Entity>(entity: E, p: Extract<Primitive, { kind: "line" | "rect" | "circle" }>): E => {
      const tone = p.tone ?? "ink";
      entity.lineWeight = cadLineWeight(lineWidthMm(p));
      // As in print, a screened line keeps its grey and only full ink takes a color.
      entity.color = (tone === "ink" ? this.drawing.ink(p.color) : null) ?? this.drawing.grey(TONE_GREY[tone]);
      const dash = p.kind === "rect" ? undefined : p.dash;
      if (dash && dash.length > 0 && dash.some((d) => d > 0)) {
        entity.lineType = this.drawing.linetype(dash, place.dashUnitsPerMm);
      }
      return entity;
    };
    const lines = (segments: ReadonlyArray<readonly [Vec2, Vec2]>, p: Extract<Primitive, { kind: "line" | "circle" }>) =>
      segments.flatMap(([a, b]) => {
        const from = mapPt(a);
        const to = mapPt(b);
        if (Math.hypot(to.x - from.x, to.y - from.y) < 1e-6) return [];
        const line = new Line();
        line.startPoint = xyz(from);
        line.endPoint = xyz(to);
        return [pen(line, p)];
      });

    switch (prim.kind) {
      case "line": {
        const out = lines(clippedLines(prim.a, prim.b, region), prim);
        count("lines", out.length);
        return out;
      }
      case "rect": {
        const { at, size } = prim;
        const corners = [at, { x: at.x + size.x, y: at.y }, { x: at.x + size.x, y: at.y + size.y }, { x: at.x, y: at.y + size.y }];
        const cut = region && !boxInside(inkBox(prim), region) ? clippedPaths([...corners, at], region) : null;
        count("lines", cut?.length ?? 1);
        return cut ? cut.map((path) => pen(polyline(path, mapPt, false), prim)) : [pen(polyline(corners, mapPt, true), prim)];
      }
      case "circle": {
        const radius = prim.r * sizeScale;
        if (!(radius > 1e-6)) return [];
        if (region && !insideRegion(prim.at, prim.r, region)) {
          const point = (i: number): Vec2 => ({ x: prim.at.x + prim.r * Math.cos((i / ARC_STEPS) * 2 * Math.PI), y: prim.at.y + prim.r * Math.sin((i / ARC_STEPS) * 2 * Math.PI) });
          const out = lines(Array.from({ length: ARC_STEPS }, (_, i) => clippedLines(point(i), point(i + 1), region)).flat(), prim);
          count("lines", out.length);
          return out;
        }
        const circle = new Circle();
        circle.center = xyz(mapPt(prim.at));
        circle.radius = radius;
        count("circles", 1);
        return [pen(circle, prim)];
      }
      case "fill": {
        const pieces = region ? clipPolygonToPieces(prim.points, decomposePolygonConvex(polygonOf(region))) : [prim.points];
        const grey = fillGrey(prim.grey, prim.tone);
        const ink = this.drawing.ink(prim.color);
        const glass = transparencyOf(prim.opacity);
        // R2000 can't store see-through: solid glass would hide what is behind it, so only its outline is drawn.
        if (glass && !this.drawing.trueColor) return [];
        return pieces.flatMap((points): Entity[] => {
          if (points.length < 3) return [];
          if (!ink && !glass && prim.grey >= WHITE) {
            const mask = maskOver(points, mapPt);
            count("masks", mask ? 1 : 0);
            return mask ? [mask] : [];
          }
          const hatch = solidFill(points, mapPt);
          hatch.color = ink ?? this.drawing.grey(grey);
          if (glass) hatch.transparency = glass;
          count("fills", 1);
          return [hatch];
        });
      }
      case "stroke": {
        if (prim.points.length < 2) return [];
        const cut = region && !boxInside(inkBox(prim), region) ? clippedPaths(prim.closed ? [...prim.points, ...prim.points.slice(0, 1)] : prim.points, region) : null;
        const polys = cut ? cut.map((path) => polyline(path, mapPt, false)) : [polyline(prim.points, mapPt, Boolean(prim.closed))];
        for (const poly of polys) {
          poly.constantWidth = prim.widthMm * sizeScale;
          poly.color = this.drawing.ink(prim.color) ?? Color.byLayer;
          const glass = transparencyOf(prim.opacity);
          if (glass) poly.transparency = glass;
        }
        count("lines", polys.length);
        return polys;
      }
      case "text": {
        if (prim.text.trim() === "" || (region && !meet(inkBox(prim), region, 0))) return [];
        const text = prim.mask ? maskedCadText(prim, mapPt, sizeScale) : cadText(prim, mapPt, sizeScale);
        // A title block's font says its own weight, whatever the text asks for.
        const font = this.fonts.find((f) => f.id === prim.font);
        const bold = font ? font.weight >= 600 : prim.bold;
        text.style = this.drawing.textStyle(faceOf({ bold, italic: prim.italic }), font?.family ?? prim.fontFamily);
        text.color = this.drawing.ink(prim.color) ?? this.drawing.grey(TEXT_TONE_GREY[prim.tone ?? "ink"]);
        count("texts", 1);
        return [text];
      }
    }
  }
}
